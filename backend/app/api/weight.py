"""Body-weight log (smart scale / Apple Health / CSV import / manual)."""
import math
import re
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session as DBSession

from app import models, schemas
from app.api.deps import get_current_user, get_owned_or_404
from app.db import get_db

router = APIRouter(prefix="/weight", tags=["weight"])

KG_TO_LBS = 2.20462262185
MAX_LBS = 1500.0

_DATE_ONLY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_ISO = re.compile(
    r"^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?"
    r"\s*(Z|z|[+-]\d{2}:?\d{2})?$"
)


def normalize_recorded_at(value: Optional[str]) -> str:
    """Return "YYYY-MM-DDTHH:MM" wall-clock time.

    A UTC offset, when present, is dropped rather than converted, so the
    minute the scale recorded (in the user's own time zone) is what is
    stored. Date-only values become midnight of that day. Missing values
    default to the current UTC minute.
    """
    if value is None or not str(value).strip():
        return datetime.utcnow().strftime("%Y-%m-%dT%H:%M")
    text = str(value).strip()
    if _DATE_ONLY.match(text):
        try:
            date.fromisoformat(text)
        except ValueError:
            raise HTTPException(status_code=422, detail=f"Invalid recorded_at {value!r}")
        return f"{text}T00:00"
    m = _ISO.match(text)
    if not m:
        raise HTTPException(
            status_code=422,
            detail="recorded_at must be an ISO-8601 timestamp or YYYY-MM-DD",
        )
    day, hh, mm = m.group(1), int(m.group(2)), int(m.group(3))
    try:
        date.fromisoformat(day)
    except ValueError:
        raise HTTPException(status_code=422, detail=f"Invalid recorded_at {value!r}")
    if hh > 23 or mm > 59:
        raise HTTPException(status_code=422, detail=f"Invalid recorded_at {value!r}")
    return f"{day}T{hh:02d}:{mm:02d}"


def _normalize_bound(value: str, *, end: bool) -> str:
    text = value.strip()
    if _DATE_ONLY.match(text):
        try:
            date.fromisoformat(text)
        except ValueError:
            raise HTTPException(status_code=422, detail=f"Invalid date {value!r}")
        return f"{text}T23:59" if end else f"{text}T00:00"
    return normalize_recorded_at(text)


def resolve_weight_lbs(data: schemas.WeightEntryWrite) -> float:
    if data.weight_lbs is not None:
        lbs = float(data.weight_lbs)
    elif data.weight_kg is not None:
        lbs = round(float(data.weight_kg) * KG_TO_LBS, 2)
    else:
        raise HTTPException(status_code=422, detail="Provide weight_lbs or weight_kg")
    if not math.isfinite(lbs) or not (0 < lbs < MAX_LBS):
        raise HTTPException(status_code=422, detail="weight must be between 0 and 1500 lbs")
    return round(lbs, 2)


def _clean_source(source: Optional[str]) -> str:
    s = (source or "manual").strip().lower()
    return s or "manual"


def _owned_query(db: DBSession, user: models.User):
    return db.query(models.WeightEntry).filter(
        models.WeightEntry.owner_user_id == user.user_id
    )


def upsert_entry(db: DBSession, user: models.User, data: schemas.WeightEntryWrite):
    """Create or update the entry keyed by (owner, recorded_at minute, source)."""
    recorded_at = normalize_recorded_at(data.recorded_at)
    weight_lbs = resolve_weight_lbs(data)
    source = _clean_source(data.source)
    supplied = data.model_fields_set
    row = _owned_query(db, user).filter(
        models.WeightEntry.recorded_at == recorded_at,
        models.WeightEntry.source == source,
    ).first()
    now = datetime.utcnow()
    if row is None:
        row = models.WeightEntry(
            owner_user_id=user.user_id,
            recorded_at=recorded_at,
            weight_lbs=weight_lbs,
            body_fat_pct=data.body_fat_pct,
            bmi=data.bmi,
            source=source,
            note=data.note,
            created_at=now,
            updated_at=now,
        )
        db.add(row)
        db.flush()
        return row, True
    row.weight_lbs = weight_lbs
    # Only overwrite optional fields the client actually sent.
    if "body_fat_pct" in supplied:
        row.body_fat_pct = data.body_fat_pct
    if "bmi" in supplied:
        row.bmi = data.bmi
    if "note" in supplied:
        row.note = data.note
    row.updated_at = now
    db.flush()
    return row, False


def summarize(entries) -> dict:
    """Summary over entries ordered chronologically."""
    if not entries:
        return {"count": 0}
    latest = entries[-1]
    earliest = entries[0]
    weights = [e.weight_lbs for e in entries]
    latest_day = date.fromisoformat(latest.recorded_at[:10])
    start_day = (latest_day - timedelta(days=6)).isoformat()
    recent = [e.weight_lbs for e in entries if e.recorded_at[:10] >= start_day]
    return {
        "latest_lbs": latest.weight_lbs,
        "latest_recorded_at": latest.recorded_at,
        "latest_body_fat_pct": latest.body_fat_pct,
        "latest_bmi": latest.bmi,
        "change_lbs": round(latest.weight_lbs - earliest.weight_lbs, 2) if len(entries) >= 2 else None,
        "avg_7d_lbs": round(sum(recent) / len(recent), 2) if recent else None,
        "min_lbs": min(weights),
        "max_lbs": max(weights),
        "count": len(entries),
    }


@router.get("", response_model=schemas.WeightListResponse)
def list_weight(
    days: str = Query("90", description="Look-back window in days, or 'all'"),
    from_: Optional[str] = Query(None, alias="from"),
    to: Optional[str] = None,
    limit: Optional[int] = Query(None, ge=1, le=10000),
    current_user: models.User = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """Weigh-ins in chronological order plus a summary.

    Window: `from`/`to` (dates or timestamps, inclusive) when given;
    otherwise the last `days` days (default 90, `all` for everything).
    The summary covers the whole window; `limit` keeps only the most
    recent N entries in the returned list.
    """
    query = _owned_query(db, current_user)
    if from_ or to:
        if from_:
            query = query.filter(models.WeightEntry.recorded_at >= _normalize_bound(from_, end=False))
        if to:
            query = query.filter(models.WeightEntry.recorded_at <= _normalize_bound(to, end=True))
    else:
        d = (days or "90").strip().lower()
        if d != "all":
            try:
                n = int(d)
            except ValueError:
                raise HTTPException(status_code=422, detail="days must be a positive integer or 'all'")
            if n < 1 or n > 36500:
                raise HTTPException(status_code=422, detail="days must be between 1 and 36500, or 'all'")
            start = (datetime.now(timezone.utc).date() - timedelta(days=n - 1)).isoformat()
            query = query.filter(models.WeightEntry.recorded_at >= f"{start}T00:00")
    entries = query.order_by(
        models.WeightEntry.recorded_at.asc(), models.WeightEntry.created_at.asc()
    ).all()
    summary = summarize(entries)
    if limit is not None:
        entries = entries[-limit:]
    return {"entries": entries, "summary": summary}


@router.post("", response_model=schemas.WeightUpsertResponse)
def save_weight(
    data: schemas.WeightEntryWrite,
    response: Response,
    current_user: models.User = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """Create a weigh-in, or update the one with the same minute and source."""
    row, created = upsert_entry(db, current_user, data)
    db.commit()
    db.refresh(row)
    response.status_code = 201 if created else 200
    out = schemas.WeightEntryResponse.model_validate(row).model_dump()
    return {**out, "created": created}


@router.post("/bulk", response_model=schemas.WeightBulkResponse)
def save_weight_bulk(
    data: schemas.WeightBulkWrite,
    current_user: models.User = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """Upsert many weigh-ins, deduplicated by (recorded_at minute, source)."""
    inserted = updated = 0
    try:
        for i, item in enumerate(data.entries):
            try:
                _, created = upsert_entry(db, current_user, item)
            except HTTPException as exc:
                raise HTTPException(status_code=exc.status_code, detail=f"entries[{i}]: {exc.detail}")
            if created:
                inserted += 1
            else:
                updated += 1
    except HTTPException:
        db.rollback()
        raise
    db.commit()
    return {"inserted": inserted, "updated": updated, "total": len(data.entries)}


@router.delete("/{entry_id}", status_code=204)
def delete_weight(
    entry_id: str,
    current_user: models.User = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    row = get_owned_or_404(
        db, models.WeightEntry, models.WeightEntry.id, entry_id,
        current_user.user_id, "Weight entry not found",
    )
    db.delete(row)
    db.commit()
