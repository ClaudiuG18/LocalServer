const { DAY_MS } = require("./retention.service");

// =====================================================
// COMBINED DAILY STATISTICS
// =====================================================

function getCombinedDailyStatistics(db, deviceId, from, to) {
  if (
    typeof deviceId !== "string" ||
    deviceId.trim().length === 0 ||
    deviceId.length > 64
  ) {
    throw new Error("Invalid device ID");
  }

  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    from >= to ||
    from % DAY_MS !== 0 ||
    to % DAY_MS !== 0
  ) {
    throw new Error("Invalid daily time range");
  }

  const rows = db
    .prepare(
      `
    WITH raw_samples AS (
      SELECT
        device_id,

        sampled_at -
          (sampled_at % ${DAY_MS}) AS day_start,

        CASE
          WHEN sensor_valid IS NOT 0
          THEN temp
        END AS valid_temp,

        CASE
          WHEN sensor_valid IS NOT 0
          THEN humidity
        END AS valid_humidity

      FROM telemetry_history

      WHERE device_id = ?
        AND sampled_at >= ?
        AND sampled_at < ?
    ),

    daily_parts AS (

      -- Aggregate recent raw telemetry.

      SELECT
        device_id,
        day_start,

        COUNT(*) AS sample_count,

        COUNT(valid_temp) AS temp_count,
        MIN(valid_temp) AS temp_min,
        MAX(valid_temp) AS temp_max,
        COALESCE(SUM(valid_temp), 0) AS temp_sum,

        COUNT(valid_humidity) AS humidity_count,
        MIN(valid_humidity) AS humidity_min,
        MAX(valid_humidity) AS humidity_max,

        COALESCE(
          SUM(valid_humidity),
          0
        ) AS humidity_sum

      FROM raw_samples

      GROUP BY device_id, day_start

      UNION ALL

      -- Include previously archived statistics.

      SELECT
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

      FROM telemetry_daily

      WHERE device_id = ?
        AND day_start >= ?
        AND day_start < ?
    )

    -- Combine raw and archived statistics.

    SELECT
      device_id AS deviceId,
      day_start AS dayStart,

      SUM(sample_count) AS sampleCount,

      SUM(temp_count) AS tempCount,

      MIN(temp_min) AS tempMin,

      MAX(temp_max) AS tempMax,

      CASE
        WHEN SUM(temp_count) > 0
        THEN SUM(temp_sum) * 1.0 / SUM(temp_count)
        ELSE NULL
      END AS tempAvg,

      SUM(humidity_count) AS humidityCount,

      MIN(humidity_min) AS humidityMin,

      MAX(humidity_max) AS humidityMax,

      CASE
        WHEN SUM(humidity_count) > 0
        THEN SUM(humidity_sum) * 1.0 /
          SUM(humidity_count)
        ELSE NULL
      END AS humidityAvg

    FROM daily_parts

    GROUP BY device_id, day_start

    ORDER BY day_start ASC
  `,
    )
    .all(deviceId, from, to, deviceId, from, to);

  return rows.map((row) => ({
    ...row,
  }));
}

module.exports = {
  getCombinedDailyStatistics,
};
