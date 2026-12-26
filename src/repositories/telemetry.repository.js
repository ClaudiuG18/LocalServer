const SAMPLE_INTERVAL_MS = 60_000;

class TelemetryRepository {
  constructor(db) {
    this.db = db;

    this.insertStatement = db.prepare(`
      INSERT INTO telemetry_history (
        device_id,
        sampled_at,
        minute_bucket,
        temp,
        raw_temp,
        humidity,
        setpoint,
        calibration,
        hysteresis,
        relay,
        sensor_valid
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)

      ON CONFLICT(device_id, minute_bucket)
      DO NOTHING
    `);

    this.findStatement = db.prepare(`
      SELECT
        device_id AS deviceId,
        sampled_at AS sampledAt,
        temp,
        raw_temp AS rawTemp,
        humidity AS hum,
        setpoint,
        calibration AS calibTemp,
        hysteresis AS hyst,
        relay,
        sensor_valid AS sensorValid

      FROM telemetry_history

      WHERE device_id = ?
        AND sampled_at >= ?
        AND sampled_at < ?

      ORDER BY sampled_at ASC

      LIMIT ?
    `);
  }

  // =====================================================
  // RECORD TELEMETRY
  // =====================================================

  record(device) {
    const timestamp = device.lastUpdate;

    if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
      throw new Error("Invalid telemetry timestamp");
    }

    const minuteBucket =
      Math.floor(timestamp / SAMPLE_INTERVAL_MS) * SAMPLE_INTERVAL_MS;

    const sensorValid =
      typeof device.sensorValid === "boolean"
        ? Number(device.sensorValid)
        : null;

    const result = this.insertStatement.run(
      device.id,
      timestamp,
      minuteBucket,
      device.temp,
      device.rawTemp,
      device.hum,
      device.setpoint,
      device.calibTemp,
      device.hyst,
      device.relay,
      sensorValid,
    );

    return result.changes === 1;
  }

  // =====================================================
  // READ HISTORY
  // =====================================================

  findByDevice(deviceId, from, to, limit = 1440) {
    if (typeof deviceId !== "string" || deviceId.trim().length === 0) {
      throw new Error("Invalid device ID");
    }

    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < 0 ||
      from >= to
    ) {
      throw new Error("Invalid time range");
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 10000) {
      throw new Error("Invalid history limit");
    }

    const rows = this.findStatement.all(deviceId, from, to, limit);

    return rows.map((row) => ({
      ...row,

      sensorValid: row.sensorValid === null ? null : row.sensorValid === 1,
    }));
  }
}

module.exports = {
  TelemetryRepository,
  SAMPLE_INTERVAL_MS,
};
