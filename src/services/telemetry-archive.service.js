const {
  calculateCutoff,
  DEFAULT_RETENTION_DAYS,
} = require("./retention.service");

// =====================================================
// ARCHIVE EXPIRED TELEMETRY
// =====================================================

function archiveExpiredTelemetry(
  db,
  { now = Date.now(), retentionDays = DEFAULT_RETENTION_DAYS } = {},
) {
  const cutoff = calculateCutoff(now, retentionDays);

  db.exec("SAVEPOINT telemetry_archive");

  try {
    const aggregated = db
      .prepare(
        `
      INSERT INTO telemetry_daily (
        device_id,
        day_start,
        sample_count,
        temp_count,
        temp_min,
        temp_max,
        temp_sum,
        humidity_count,
        humidity_min,
        humidity_max,
        humidity_sum
      )

      SELECT
        device_id,

        sampled_at - (sampled_at % 86400000),

        COUNT(*),

        COUNT(
          CASE
            WHEN sensor_valid IS NOT 0
            THEN temp
          END
        ),

        MIN(
          CASE
            WHEN sensor_valid IS NOT 0
            THEN temp
          END
        ),

        MAX(
          CASE
            WHEN sensor_valid IS NOT 0
            THEN temp
          END
        ),

        COALESCE(
          SUM(
            CASE
              WHEN sensor_valid IS NOT 0
              THEN temp
            END
          ),
          0
        ),

        COUNT(
          CASE
            WHEN sensor_valid IS NOT 0
            THEN humidity
          END
        ),

        MIN(
          CASE
            WHEN sensor_valid IS NOT 0
            THEN humidity
          END
        ),

        MAX(
          CASE
            WHEN sensor_valid IS NOT 0
            THEN humidity
          END
        ),

        COALESCE(
          SUM(
            CASE
              WHEN sensor_valid IS NOT 0
              THEN humidity
            END
          ),
          0
        )

      FROM telemetry_history

      WHERE sampled_at < ?

      GROUP BY
        device_id,
        sampled_at - (sampled_at % 86400000)

      ON CONFLICT(device_id, day_start)
      DO UPDATE SET

        sample_count =
          telemetry_daily.sample_count +
          excluded.sample_count,

        temp_count =
          telemetry_daily.temp_count +
          excluded.temp_count,

        temp_sum =
          telemetry_daily.temp_sum +
          excluded.temp_sum,

        temp_min = CASE
          WHEN telemetry_daily.temp_min IS NULL
            THEN excluded.temp_min

          WHEN excluded.temp_min IS NULL
            THEN telemetry_daily.temp_min

          ELSE MIN(
            telemetry_daily.temp_min,
            excluded.temp_min
          )
        END,

        temp_max = CASE
          WHEN telemetry_daily.temp_max IS NULL
            THEN excluded.temp_max

          WHEN excluded.temp_max IS NULL
            THEN telemetry_daily.temp_max

          ELSE MAX(
            telemetry_daily.temp_max,
            excluded.temp_max
          )
        END,

        humidity_count =
          telemetry_daily.humidity_count +
          excluded.humidity_count,

        humidity_sum =
          telemetry_daily.humidity_sum +
          excluded.humidity_sum,

        humidity_min = CASE
          WHEN telemetry_daily.humidity_min IS NULL
            THEN excluded.humidity_min

          WHEN excluded.humidity_min IS NULL
            THEN telemetry_daily.humidity_min

          ELSE MIN(
            telemetry_daily.humidity_min,
            excluded.humidity_min
          )
        END,

        humidity_max = CASE
          WHEN telemetry_daily.humidity_max IS NULL
            THEN excluded.humidity_max

          WHEN excluded.humidity_max IS NULL
            THEN telemetry_daily.humidity_max

          ELSE MAX(
            telemetry_daily.humidity_max,
            excluded.humidity_max
          )
        END
    `,
      )
      .run(cutoff);

    // Delete raw samples only after successful
    // aggregation, inside the same transaction.

    const deleted = db
      .prepare(
        `
      DELETE FROM telemetry_history
      WHERE sampled_at < ?
    `,
      )
      .run(cutoff);

    db.exec("RELEASE SAVEPOINT telemetry_archive");

    return {
      cutoff,
      retentionDays,
      archivedSamples: deleted.changes,
      dailyGroups: aggregated.changes,
    };
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT telemetry_archive");
    db.exec("RELEASE SAVEPOINT telemetry_archive");
    throw error;
  }
}

// =====================================================
// READ ARCHIVED DAILY STATISTICS
// =====================================================

function getDailyStatistics(db, deviceId, from, to) {
  const rows = db
    .prepare(
      `
    SELECT
      device_id AS deviceId,
      day_start AS dayStart,

      sample_count AS sampleCount,

      temp_count AS tempCount,
      temp_min AS tempMin,
      temp_max AS tempMax,

      CASE
        WHEN temp_count > 0
          THEN temp_sum / temp_count
        ELSE NULL
      END AS tempAvg,

      humidity_count AS humidityCount,
      humidity_min AS humidityMin,
      humidity_max AS humidityMax,

      CASE
        WHEN humidity_count > 0
          THEN humidity_sum / humidity_count
        ELSE NULL
      END AS humidityAvg

    FROM telemetry_daily

    WHERE device_id = ?
      AND day_start >= ?
      AND day_start < ?

    ORDER BY day_start ASC
  `,
    )
    .all(deviceId, from, to);

  return rows.map((row) => ({
    ...row,
  }));
}

module.exports = {
  archiveExpiredTelemetry,
  getDailyStatistics,
};
