const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULT_RETENTION_DAYS = 730;

// =====================================================
// CONFIGURABLE RETENTION CUTOFF
// =====================================================

function calculateCutoff(
  now = Date.now(),
  retentionDays = DEFAULT_RETENTION_DAYS,
) {
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new Error("Invalid current timestamp");
  }

  if (
    !Number.isInteger(retentionDays) ||
    retentionDays < 1 ||
    retentionDays > 36500
  ) {
    throw new Error("Invalid retention period");
  }

  const todayStart = Math.floor(now / DAY_MS) * DAY_MS;

  return Math.max(0, todayStart - retentionDays * DAY_MS);
}

// =====================================================
// RETENTION ANALYSIS - READ ONLY
// =====================================================

function getRetentionReport(
  db,
  now = Date.now(),
  retentionDays = DEFAULT_RETENTION_DAYS,
) {
  const cutoff = calculateCutoff(now, retentionDays);

  const total = db
    .prepare(
      `
    SELECT COUNT(*) AS count
    FROM telemetry_history
  `,
    )
    .get();

  const eligible = db
    .prepare(
      `
    SELECT
      COUNT(*) AS count,
      MIN(sampled_at) AS oldest,
      MAX(sampled_at) AS newest
    FROM telemetry_history
    WHERE sampled_at < ?
  `,
    )
    .get(cutoff);

  const devices = db
    .prepare(
      `
    SELECT
      device_id AS deviceId,
      COUNT(*) AS count

    FROM telemetry_history

    WHERE sampled_at < ?

    GROUP BY device_id
    ORDER BY device_id
  `,
    )
    .all(cutoff);

  return {
    retentionDays,
    cutoff,

    totalSamples: total.count,

    eligibleSamples: eligible.count,

    retainedSamples: total.count - eligible.count,

    oldestEligibleSample: eligible.oldest,
    newestEligibleSample: eligible.newest,

    devices: devices.map((device) => ({
      ...device,
    })),

    dryRun: true,
  };
}

module.exports = {
  DAY_MS,
  DEFAULT_RETENTION_DAYS,
  calculateCutoff,
  getRetentionReport,
};
