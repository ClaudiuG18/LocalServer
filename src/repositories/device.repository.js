class DeviceRepository {
  constructor(db) {
    this.db = db;

    this.upsertStatement = db.prepare(`
      INSERT INTO devices (
        id,
        first_seen,
        last_seen,
        current_json
      )
      VALUES (?, ?, ?, ?)

      ON CONFLICT(id) DO UPDATE SET
        last_seen = excluded.last_seen,
        current_json = excluded.current_json
    `);

    this.findByIdStatement = db.prepare(`
      SELECT id, last_seen, current_json
      FROM devices
      WHERE id = ?
    `);

    this.findAllStatement = db.prepare(`
      SELECT id, last_seen, current_json
      FROM devices
      ORDER BY first_seen, id
    `);

    this.countStatement = db.prepare(`
      SELECT COUNT(*) AS count
      FROM devices
    `);
  }

  // =====================================================
  // INSERT OR UPDATE
  // =====================================================

  upsert(device) {
    if (
      !device ||
      typeof device.id !== "string" ||
      device.id.trim().length === 0 ||
      device.id.length > 64
    ) {
      throw new Error("Invalid device ID");
    }

    if (!Number.isSafeInteger(device.lastUpdate) || device.lastUpdate < 0) {
      throw new Error("Invalid device timestamp");
    }

    this.upsertStatement.run(
      device.id,
      device.lastUpdate,
      device.lastUpdate,
      JSON.stringify(device),
    );
  }

  // =====================================================
  // FIND ONE DEVICE
  // =====================================================

  findById(id) {
    const row = this.findByIdStatement.get(id);

    return row ? this.deserialize(row) : null;
  }

  // =====================================================
  // FIND ALL DEVICES
  // =====================================================

  findAll() {
    return this.findAllStatement.all().map((row) => this.deserialize(row));
  }

  // =====================================================
  // COUNT DEVICES
  // =====================================================

  count() {
    return this.countStatement.get().count;
  }

  // =====================================================
  // DESERIALIZATION
  // =====================================================

  deserialize(row) {
    return {
      ...JSON.parse(row.current_json),
      id: row.id,
      lastUpdate: row.last_seen,
    };
  }
}

module.exports = {
  DeviceRepository,
};
