class CommandRepository {
  constructor(db) {
    this.db = db;

    this.insertStatement = db.prepare(`
      INSERT INTO commands (
        command_id,
        device_id,
        values_json,
        expected_boot_id,
        expected_revision,
        status,
        created_at,
        expires_at,
        sent_at,
        completed_at,
        attempts,
        settings_persisted,
        reason
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.updateStatement = db.prepare(`
      UPDATE commands
      SET
        status = ?,
        sent_at = ?,
        completed_at = ?,
        attempts = ?,
        settings_persisted = ?,
        reason = ?
      WHERE command_id = ?
    `);

    this.eventStatement = db.prepare(`
      INSERT INTO command_events (
        command_id,
        event_type,
        status,
        occurred_at,
        attempts,
        settings_persisted,
        reason
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    this.findStatement = db.prepare(`
      SELECT *
      FROM commands
      WHERE command_id = ?
    `);

    this.findByDeviceStatement = db.prepare(`
      SELECT *
      FROM commands
      WHERE device_id = ?
      ORDER BY created_at DESC, command_id DESC
      LIMIT ?
    `);

    this.findEventsStatement = db.prepare(`
      SELECT
        event_id AS eventId,
        command_id AS commandId,
        event_type AS eventType,
        status,
        occurred_at AS occurredAt,
        attempts,
        settings_persisted AS settingsPersisted,
        reason

      FROM command_events

      WHERE command_id = ?

      ORDER BY event_id ASC
    `);

    this.interruptedStatement = db.prepare(`
      SELECT *
      FROM commands
      WHERE status IN ('pending', 'sent')
    `);
  }

  // =====================================================
  // BOOLEAN CONVERSION
  // =====================================================

  toDatabaseBoolean(value) {
    return typeof value === "boolean" ? Number(value) : null;
  }

  fromDatabaseBoolean(value) {
    return value === null ? null : value === 1;
  }

  // =====================================================
  // TRANSACTION
  // =====================================================

  transaction(callback) {
    this.db.exec("BEGIN IMMEDIATE");

    try {
      const result = callback();

      this.db.exec("COMMIT");

      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // =====================================================
  // RECORD COMMAND AND EVENT
  // =====================================================

  record(command, eventType, occurredAt) {
    return this.transaction(() => {
      this.write(command, eventType, occurredAt);
    });
  }

  // Internal write operation.
  // Must run inside a transaction.

  write(command, eventType, occurredAt) {
    const persisted = this.toDatabaseBoolean(command.settingsPersisted);

    if (eventType === "queued") {
      this.insertStatement.run(
        command.commandId,
        command.deviceId,
        JSON.stringify(command.values),
        command.expectedBootId,
        command.expectedRevision,
        command.status,
        command.createdAt,
        command.expiresAt,
        command.sentAt,
        command.completedAt,
        command.attempts,
        persisted,
        command.reason,
      );
    } else {
      const result = this.updateStatement.run(
        command.status,
        command.sentAt,
        command.completedAt,
        command.attempts,
        persisted,
        command.reason,
        command.commandId,
      );

      if (result.changes !== 1) {
        throw new Error("Command not found");
      }
    }

    this.eventStatement.run(
      command.commandId,
      eventType,
      command.status,
      occurredAt,
      command.attempts,
      persisted,
      command.reason,
    );
  }

  // =====================================================
  // DESERIALIZATION
  // =====================================================

  deserialize(row) {
    return {
      commandId: row.command_id,
      deviceId: row.device_id,

      values: JSON.parse(row.values_json),

      expectedBootId: row.expected_boot_id,
      expectedRevision: row.expected_revision,

      status: row.status,

      createdAt: row.created_at,
      expiresAt: row.expires_at,

      sentAt: row.sent_at,
      completedAt: row.completed_at,

      attempts: row.attempts,

      settingsPersisted: this.fromDatabaseBoolean(row.settings_persisted),

      reason: row.reason,
    };
  }

  // =====================================================
  // FIND COMMAND
  // =====================================================

  findById(commandId) {
    const row = this.findStatement.get(commandId);

    return row ? this.deserialize(row) : null;
  }

  // =====================================================
  // DEVICE COMMAND HISTORY
  // =====================================================

  findByDevice(deviceId, limit = 100) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new Error("Invalid command history limit");
    }

    return this.findByDeviceStatement
      .all(deviceId, limit)
      .map((row) => this.deserialize(row));
  }

  // =====================================================
  // COMMAND EVENTS
  // =====================================================

  findEvents(commandId) {
    return this.findEventsStatement.all(commandId).map((row) => ({
      ...row,

      settingsPersisted: this.fromDatabaseBoolean(row.settingsPersisted),
    }));
  }

  // =====================================================
  // BACKEND RESTART RECOVERY
  // =====================================================

  recoverInterrupted(now) {
    return this.transaction(() => {
      const rows = this.interruptedStatement.all();

      for (const row of rows) {
        const command = this.deserialize(row);

        command.status =
          command.status === "pending" ? "cancelled" : "unconfirmed";

        command.reason = "backend_restarted";
        command.completedAt = now;

        this.write(command, "backend_restart", now);
      }

      return rows.length;
    });
  }
}

module.exports = {
  CommandRepository,
};
