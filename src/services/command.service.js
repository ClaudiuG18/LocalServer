const { randomUUID } = require("node:crypto");

const {
  validateControlCommand,
} = require("../validation/thermostat.validation");

const { DEVICE_OFFLINE_TIMEOUT_MS } = require("./device.service");

const COMMAND_TTL_MS = 60_000;

class CommandManager {
  constructor({
    clock = Date.now,
    idFactory = randomUUID,
    onTransition = () => {},
  } = {}) {
    this.commands = new Map();

    this.clock = clock;
    this.idFactory = idFactory;
    this.onTransition = onTransition;
  }

  // ===================================================
  // HELPERS
  // ===================================================

  isActive(command) {
    return command.status === "pending" || command.status === "sent";
  }

  snapshot(command) {
    return {
      ...command,
      values: { ...command.values },
    };
  }

  commitTransition(command, eventType, occurredAt = this.clock()) {
    // Persist the new state before modifying
    // the in-memory command map.

    this.onTransition(this.snapshot(command), eventType, occurredAt);

    this.commands.set(command.deviceId, command);

    return command;
  }

  expireCommand(command, now) {
    // A delivery attempt does not prove that the ESP received or
    // applied the command. A missing ACK therefore leaves it unconfirmed.
    const attempted = command.status === "sent" || command.attempts > 0;

    return this.commitTransition(
      {
        ...command,
        status: attempted ? "unconfirmed" : "expired",
        reason: attempted ? "ack_timeout" : command.reason,
        completedAt: now,
      },
      attempted ? "ack_timeout" : "expired",
      now,
    );
  }

  getInternal(deviceId) {
    const command = this.commands.get(deviceId);

    if (!command) return null;

    const now = this.clock();

    if (this.isActive(command) && now >= command.expiresAt) {
      return this.expireCommand(command, now);
    }

    return command;
  }

  getStatus(deviceId) {
    const command = this.getInternal(deviceId);

    return command ? this.snapshot(command) : null;
  }

  // ===================================================
  // QUEUE COMMAND
  // ===================================================

  queue(device, input) {
    if (
      !device ||
      typeof device.id !== "string" ||
      device.protocolVersion !== 2 ||
      typeof device.bootId !== "string" ||
      device.bootId.length === 0 ||
      !Number.isSafeInteger(device.settingsRevision) ||
      device.settingsRevision < 0
    ) {
      return {
        ok: false,
        error: "Unsupported device protocol",
      };
    }

    const now = this.clock();

    if (
      !Number.isFinite(device.lastUpdate) ||
      now - device.lastUpdate >= DEVICE_OFFLINE_TIMEOUT_MS
    ) {
      return {
        ok: false,
        error: "Device is offline",
      };
    }

    const validation = validateControlCommand(input);

    if (!validation.ok) {
      return validation;
    }

    const existing = this.getInternal(device.id);

    if (existing && this.isActive(existing)) {
      return {
        ok: false,
        error: "A command is already pending",
      };
    }

    const command = {
      commandId: this.idFactory(),
      deviceId: device.id,

      values: validation.value,

      expectedBootId: device.bootId,
      expectedRevision: device.settingsRevision,

      status: "pending",

      createdAt: now,
      expiresAt: now + COMMAND_TTL_MS,

      sentAt: null,
      completedAt: null,

      attempts: 0,
      settingsPersisted: null,
      reason: null,
    };

    this.commitTransition(command, "queued", now);

    return {
      ok: true,
      command: this.snapshot(command),
    };
  }

  // ===================================================
  // GET COMMAND FOR ESP
  // ===================================================

  nextForDevice(device) {
    if (device.protocolVersion !== 2) {
      return null;
    }

    const command = this.getInternal(device.id);

    if (!command || !this.isActive(command)) {
      return null;
    }

    const now = this.clock();

    if (now >= command.expiresAt) {
      this.expireCommand(command, now);
      return null;
    }

    // Reject outdated commands.

    if (
      device.bootId !== command.expectedBootId ||
      device.settingsRevision !== command.expectedRevision
    ) {
      this.commitTransition(
        {
          ...command,

          status: command.attempts === 0 ? "cancelled" : "unconfirmed",

          reason:
            device.bootId !== command.expectedBootId
              ? "boot_changed"
              : "revision_changed",

          completedAt: now,
        },
        "conflict",
        now,
      );

      return null;
    }

    // Prepare the next delivery attempt.

    const updated = {
      ...command,

      status: "sent",

      sentAt: command.sentAt ?? now,

      attempts: command.attempts + 1,
    };

    const eventType = command.attempts === 0 ? "sent" : "retry";

    this.commitTransition(updated, eventType, now);

    return {
      commandId: updated.commandId,

      expectedBootId: updated.expectedBootId,
      expectedRevision: updated.expectedRevision,

      expiresInMs: Math.max(0, updated.expiresAt - now),

      values: { ...updated.values },
    };
  }

  // ===================================================
  // ACKNOWLEDGE COMMAND
  // ===================================================

  acknowledge(device, ack) {
    if (device.protocolVersion !== 2 || !ack || typeof ack !== "object") {
      return false;
    }

    const command = this.getInternal(device.id);

    if (
      !command ||
      command.status !== "sent" ||
      ack.commandId !== command.commandId ||
      device.bootId !== command.expectedBootId
    ) {
      return false;
    }

    if (ack.status !== "applied" && ack.status !== "rejected") {
      return false;
    }

    if (
      ack.status === "applied" &&
      typeof ack.settingsPersisted !== "boolean"
    ) {
      return false;
    }

    const now = this.clock();

    if (now >= command.expiresAt) {
      this.expireCommand(command, now);
      return false;
    }

    const updated = {
      ...command,

      status: ack.status,

      settingsPersisted:
        ack.status === "applied" ? ack.settingsPersisted : null,

      reason: typeof ack.reason === "string" ? ack.reason : null,

      completedAt: now,
    };

    this.commitTransition(updated, "acknowledged", now);

    return true;
  }
}

module.exports = {
  CommandManager,
  COMMAND_TTL_MS,
};
