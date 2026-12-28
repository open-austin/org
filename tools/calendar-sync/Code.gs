/**
 * Sync invites from admin@open-austin.org primary calendar
 * to the shared Open Austin Events calendar.
 *
 * Goal:
 * - admin@open-austin.org gets invited to an event
 * - script accepts the invite as admin
 * - script copies each event occurrence to the public Open Austin Events calendar
 *
 * Run this script as admin@open-austin.org.
 */

const SOURCE_CALENDAR_ID = 'admin@open-austin.org';

const DEST_CALENDAR_ID =
  'c_0fb4250e2be52d15e2f939840166b3adbe7695490b4136b48bc0dcbfd30f182a@group.calendar.google.com';

const LOOKBACK_DAYS = 14;
const LOOKAHEAD_DAYS = 180;

// New key: unique per event occurrence.
// Important for recurring events.
const SOURCE_KEY_TAG_KEY = 'oa_source_event_key';

// Legacy key from older script.
// Older copies used only source event ID, which breaks recurring events.
const SOURCE_ID_TAG_KEY = 'oa_source_event_id';

const SYNCED_NOTE = 'Synced from admin@open-austin.org invite.';

const REQUIRE_OA_TITLE_TOKEN = false;
const OA_TITLE_TOKEN = '[OA]';

// Safety rails.
const MAX_WRITE_OPERATIONS_PER_RUN = 25;

// Cleanup settings.
const CLEANUP_DUPLICATES = true;
const MAX_DUPLICATE_DELETES_PER_RUN = 10;

const CLEANUP_LEGACY_COPIES = true;
const MAX_LEGACY_DELETES_PER_RUN = 10;

// Orphan cleanup.
// Orphans are copied destination events whose source occurrence no longer appears
// in the scanned source-calendar window.
const DELETE_ORPHANS = true;
const ORPHAN_GRACE_DAYS = 3;
const MAX_ORPHAN_DELETES_PER_RUN = 5;

let writeOps = 0;
let stopWrites = false;

function syncAdminInvitesToOpenAustinEvents() {
  writeOps = 0;
  stopWrites = false;

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(10000)) {
    console.log('Another calendar sync is already running. Skipping this run.');
    return;
  }

  try {
    runCalendarSync_();
  } finally {
    lock.releaseLock();
  }
}

function runCalendarSync_() {
  const source = CalendarApp.getCalendarById(SOURCE_CALENDAR_ID);
  const dest = CalendarApp.getCalendarById(DEST_CALENDAR_ID);

  if (!source) {
    throw new Error(`Could not find source calendar: ${SOURCE_CALENDAR_ID}`);
  }

  if (!dest) {
    throw new Error(`Could not find destination calendar: ${DEST_CALENDAR_ID}`);
  }

  const now = new Date();
  const start = new Date(now.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const end = new Date(now.getTime() + LOOKAHEAD_DAYS * 24 * 60 * 60 * 1000);

  const sourceEvents = source.getEvents(start, end);
  const destEvents = dest.getEvents(start, end);

  console.log(
    `Scanning ${sourceEvents.length} source events and ${destEvents.length} destination events.`
  );

  const destBySourceKey = {};
  const duplicateDestEvents = [];
  const legacyCopiedEvents = [];

  for (const destEvent of destEvents) {
    const sourceKey = getSourceKeyFromCopiedEvent_(destEvent);

    if (sourceKey) {
      if (!destBySourceKey[sourceKey]) {
        destBySourceKey[sourceKey] = destEvent;
      } else {
        console.log(
          `Duplicate copied event found for source key ${sourceKey}: ${destEvent.getTitle()}`
        );
        duplicateDestEvents.push(destEvent);
      }
      continue;
    }

    if (isLegacyCopiedEvent_(destEvent)) {
      console.log(`Legacy copied event found: ${destEvent.getTitle()}`);
      legacyCopiedEvents.push(destEvent);
    }
  }

  // First remove old duplicate events created by earlier runaway syncs.
  if (CLEANUP_DUPLICATES && duplicateDestEvents.length > 0) {
    cleanupDuplicateCopiedEvents_(duplicateDestEvents);
    console.log(
      'Duplicate cleanup run complete. Stopping before normal sync to avoid extra Calendar writes.'
    );
    console.log(`Write operations attempted: ${writeOps}.`);
    return;
  }

  // Then remove old legacy copied events that used only source event ID.
  // Those are unsafe for recurring events.
  if (CLEANUP_LEGACY_COPIES && legacyCopiedEvents.length > 0) {
    cleanupLegacyCopiedEvents_(legacyCopiedEvents);
    console.log(
      'Legacy cleanup run complete. Stopping before normal sync to avoid extra Calendar writes.'
    );
    console.log(`Write operations attempted: ${writeOps}.`);
    return;
  }

  const liveCopyableSourceKeys = new Set();

  for (const src of sourceEvents) {
    const title = src.getTitle() || '(Untitled event)';

    if (!isCopyableSourceEvent_(src, title)) {
      continue;
    }

    const sourceKey = getSourceKeyForSourceEvent_(src);
    liveCopyableSourceKeys.add(sourceKey);

    const myStatus = src.getMyStatus();

    // Accept admin invite.
    if (myStatus !== CalendarApp.GuestStatus.YES) {
      tryWrite_(`RSVP yes for "${title}"`, () => {
        src.setMyStatus(CalendarApp.GuestStatus.YES);
      });
    }

    const description = buildDescription_(src, sourceKey);
    const location = src.getLocation() || '';
    const existing = destBySourceKey[sourceKey];

    if (existing) {
      updateCopiedEventIfNeeded_(existing, src, title, description, location);
    } else {
      createCopiedEvent_(dest, src, title, description, location, sourceKey);
    }
  }

  if (DELETE_ORPHANS) {
    deleteOrphansWithGrace_(destEvents, liveCopyableSourceKeys);
  }

  console.log(`Calendar sync complete. Write operations attempted: ${writeOps}.`);
}

function isCopyableSourceEvent_(src, title) {
  if (REQUIRE_OA_TITLE_TOKEN && !title.includes(OA_TITLE_TOKEN)) {
    return false;
  }

  const myStatus = src.getMyStatus();

  // Skip events created by admin itself on the primary calendar.
  // This script is for events admin is invited to.
  if (myStatus === CalendarApp.GuestStatus.OWNER) {
    return false;
  }

  // Copy invited / maybe / accepted events.
  // Do not copy explicitly declined events.
  return (
    myStatus === CalendarApp.GuestStatus.INVITED ||
    myStatus === CalendarApp.GuestStatus.MAYBE ||
    myStatus === CalendarApp.GuestStatus.YES
  );
}

function getSourceKeyForSourceEvent_(src) {
  const sourceId = src.getId();

  // Recurring event instances may share the same getId().
  // Adding start time makes each occurrence unique.
  const startMillis = src.isAllDayEvent()
    ? src.getAllDayStartDate().getTime()
    : src.getStartTime().getTime();

  return `${sourceId}__${startMillis}`;
}

function buildDescription_(src, sourceKey) {
  const originalDescription = src.getDescription() || '';
  const sourceId = src.getId();

  return `${originalDescription}

---
${SYNCED_NOTE}
Source event key: ${sourceKey}
Source event ID: ${sourceId}`;
}

function getSourceKeyFromCopiedEvent_(event) {
  const tag = event.getTag(SOURCE_KEY_TAG_KEY);
  if (tag) return tag;

  const description = event.getDescription() || '';

  if (!description.includes(SYNCED_NOTE)) {
    return '';
  }

  const match = description.match(/Source event key:\s*(.+)\s*$/m);
  return match ? match[1].trim() : '';
}

function isLegacyCopiedEvent_(event) {
  const hasNewKey = getSourceKeyFromCopiedEvent_(event);
  if (hasNewKey) return false;

  const oldTag = event.getTag(SOURCE_ID_TAG_KEY);
  if (oldTag) return true;

  const description = event.getDescription() || '';

  return (
    description.includes(SYNCED_NOTE) ||
    description.includes('Source event ID:')
  );
}

function createCopiedEvent_(dest, src, title, description, location, sourceKey) {
  let created = null;

  const createdOk = tryWrite_(`create copied event "${title}"`, () => {
    if (src.isAllDayEvent()) {
      created = dest.createAllDayEvent(
        title,
        src.getAllDayStartDate(),
        src.getAllDayEndDate(),
        { description, location }
      );
    } else {
      created = dest.createEvent(
        title,
        src.getStartTime(),
        src.getEndTime(),
        { description, location }
      );
    }
  });

  if (!createdOk || !created) return;

  // Description already contains source key, so even if tag write is skipped,
  // the next run can still identify the copied event.
  tryWrite_(`tag copied event "${title}"`, () => {
    created.setTag(SOURCE_KEY_TAG_KEY, sourceKey);
  });
}

function updateCopiedEventIfNeeded_(existing, src, title, description, location) {
  if ((existing.getTitle() || '') !== title) {
    tryWrite_(`update title for "${title}"`, () => {
      existing.setTitle(title);
    });
  }

  if (normalizeText_(existing.getDescription()) !== normalizeText_(description)) {
    tryWrite_(`update description for "${title}"`, () => {
      existing.setDescription(description);
    });
  }

  if ((existing.getLocation() || '') !== location) {
    tryWrite_(`update location for "${title}"`, () => {
      existing.setLocation(location);
    });
  }

  const srcAllDay = src.isAllDayEvent();
  const existingAllDay = existing.isAllDayEvent();

  if (srcAllDay) {
    const srcStart = src.getAllDayStartDate();
    const srcEnd = src.getAllDayEndDate();

    const needsDateUpdate =
      !existingAllDay ||
      !sameTime_(existing.getAllDayStartDate(), srcStart) ||
      !sameTime_(existing.getAllDayEndDate(), srcEnd);

    if (needsDateUpdate) {
      tryWrite_(`update all-day date for "${title}"`, () => {
        existing.setAllDayDates(srcStart, srcEnd);
      });
    }
  } else {
    const srcStart = src.getStartTime();
    const srcEnd = src.getEndTime();

    const needsTimeUpdate =
      existingAllDay ||
      !sameTime_(existing.getStartTime(), srcStart) ||
      !sameTime_(existing.getEndTime(), srcEnd);

    if (needsTimeUpdate) {
      tryWrite_(`update time for "${title}"`, () => {
        existing.setTime(srcStart, srcEnd);
      });
    }
  }
}

function cleanupDuplicateCopiedEvents_(duplicateDestEvents) {
  let deletedThisRun = 0;

  for (const duplicate of duplicateDestEvents) {
    if (deletedThisRun >= MAX_DUPLICATE_DELETES_PER_RUN) {
      console.log('Max duplicate deletes reached for this run.');
      break;
    }

    const deleted = tryWrite_(`delete duplicate copied event "${duplicate.getTitle()}"`, () => {
      duplicate.deleteEvent();
    });

    if (deleted) {
      deletedThisRun++;
    }
  }

  console.log(`Deleted ${deletedThisRun} duplicate copied events this run.`);
}

function cleanupLegacyCopiedEvents_(legacyCopiedEvents) {
  let deletedThisRun = 0;

  for (const legacy of legacyCopiedEvents) {
    if (deletedThisRun >= MAX_LEGACY_DELETES_PER_RUN) {
      console.log('Max legacy deletes reached for this run.');
      break;
    }

    const deleted = tryWrite_(`delete legacy copied event "${legacy.getTitle()}"`, () => {
      legacy.deleteEvent();
    });

    if (deleted) {
      deletedThisRun++;
    }
  }

  console.log(`Deleted ${deletedThisRun} legacy copied events this run.`);
}

function deleteOrphansWithGrace_(destEvents, liveCopyableSourceKeys) {
  const props = PropertiesService.getScriptProperties();
  const now = Date.now();
  let deletesThisRun = 0;

  for (const destEvent of destEvents) {
    const sourceKey = getSourceKeyFromCopiedEvent_(destEvent);
    if (!sourceKey) continue;

    const key = orphanPropertyKey_(sourceKey);

    if (liveCopyableSourceKeys.has(sourceKey)) {
      props.deleteProperty(key);
      continue;
    }

    const firstSeen = props.getProperty(key);

    if (!firstSeen) {
      props.setProperty(key, String(now));
      console.log(`Marked possible orphan copied event: ${destEvent.getTitle()}`);
      continue;
    }

    const ageDays = (now - Number(firstSeen)) / (24 * 60 * 60 * 1000);

    if (ageDays < ORPHAN_GRACE_DAYS) {
      console.log(`Possible orphan still in grace period: ${destEvent.getTitle()}`);
      continue;
    }

    if (deletesThisRun >= MAX_ORPHAN_DELETES_PER_RUN) {
      console.log('Max orphan deletes reached for this run.');
      break;
    }

    const deleted = tryWrite_(`delete orphan "${destEvent.getTitle()}"`, () => {
      destEvent.deleteEvent();
    });

    if (deleted) {
      props.deleteProperty(key);
      deletesThisRun++;
    }
  }
}

function tryWrite_(label, fn) {
  if (stopWrites) {
    console.log(`Skipping write because writes are stopped: ${label}`);
    return false;
  }

  if (writeOps >= MAX_WRITE_OPERATIONS_PER_RUN) {
    stopWrites = true;
    console.log(
      `Write cap reached (${MAX_WRITE_OPERATIONS_PER_RUN}). Skipping remaining writes.`
    );
    return false;
  }

  try {
    writeOps++;
    fn();
    return true;
  } catch (err) {
    console.log(`Write failed: ${label}. Error: ${err}`);
    stopWrites = true;
    return false;
  }
}

function sameTime_(a, b) {
  if (!a || !b) return false;
  return a.getTime() === b.getTime();
}

function normalizeText_(text) {
  return String(text || '').replace(/\r\n/g, '\n').trim();
}

function orphanPropertyKey_(sourceKey) {
  return 'oa_orphan_' + Utilities.base64EncodeWebSafe(sourceKey).slice(0, 120);
}