const { test } = require("node:test");
const assert = require("node:assert/strict");

const { openDatabase } = require("../src/database/database");

const { DeviceRepository } = require("../src/repositories/device.repository");

const { CommandRepository } = require("../src/repositories/command.repository");

const START = 1800000000000;

// =====================================================
// HELPERS
// =====================================================

function setup(t) {
  const db = openDatabase(":memory:");

  t.after(() => db.close());

  const devices = new DeviceRepository(db);

  devices.upsert({
    id: "Test1",
    lastUpdate: START,
  });

  return {
    db,
    repository: new CommandRepository(db),
  };
}

function createCommand(overrides = {}) {
  return {
    commandId: "command-1",
    deviceId: "Test1",

    values: {
      setpoint: 25,
    },

    expectedBootId: "boot-1",
    expectedRevision: 0,

    status: "pending",

    createdAt: START,
    expiresAt: START + 60000,

    sentAt: null,
    completedAt: null,

    attempts: 0,
    settingsPersisted: null,
    reason: null,

    ...overrides,
  };
}

// =====================================================
// CREATE COMMAND
// =====================================================

test("Command repository stores a queued command", (t) => {
  const { repository } = setup(t);

  const command = createCommand();

  repository.record(command, "queued", START);

  assert.deepEqual(repository.findById(command.commandId), command);

  const events = repository.findEvents(command.commandId);

  assert.equal(events.length, 1);
  assert.equal(events[0].eventType, "queued");
  assert.equal(events[0].status, "pending");
});

// =====================================================
// COMMAND LIFECYCLE
// =====================================================

test("Command repository stores lifecycle events", (t) => {
  const { repository } = setup(t);

  const command = createCommand();

  repository.record(command, "queued", START);

  command.status = "sent";
  command.attempts = 1;
  command.sentAt = START + 10000;

  repository.record(command, "sent", START + 10000);

  command.attempts = 2;

  repository.record(command, "retry", START + 20000);

  command.status = "applied";
  command.completedAt = START + 30000;
  command.settingsPersisted = true;

  repository.record(command, "acknowledged", START + 30000);

  const stored = repository.findById(command.commandId);

  assert.equal(stored.status, "applied");
  assert.equal(stored.attempts, 2);
  assert.equal(stored.settingsPersisted, true);

  const events = repository.findEvents(command.commandId);

  assert.deepEqual(
    events.map((event) => event.status),
    ["pending", "sent", "sent", "applied"],
  );
});

// =====================================================
// MULTIPLE COMMANDS
// =====================================================

test("Command history preserves previous commands", (t) => {
  const { repository } = setup(t);

  repository.record(createCommand(), "queued", START);

  repository.record(
    createCommand({
      commandId: "command-2",
      createdAt: START + 10000,
      expiresAt: START + 70000,
    }),
    "queued",
    START + 10000,
  );

  const commands = repository.findByDevice("Test1");

  assert.equal(commands.length, 2);

  assert.equal(commands[0].commandId, "command-2");

  assert.equal(commands[1].commandId, "command-1");
});

// =====================================================
// RESTART RECOVERY
// =====================================================

test("Command recovery terminates interrupted commands", (t) => {
  const { repository } = setup(t);

  const pending = createCommand({
    commandId: "pending-command",
  });

  const sent = createCommand({
    commandId: "sent-command",
  });

  const applied = createCommand({
    commandId: "applied-command",
  });

  for (const command of [pending, sent, applied]) {
    repository.record(command, "queued", START);
  }

  sent.status = "sent";
  sent.attempts = 1;
  sent.sentAt = START + 10000;

  repository.record(sent, "sent", START + 10000);

  applied.status = "sent";
  applied.attempts = 1;
  applied.sentAt = START + 10000;

  repository.record(applied, "sent", START + 10000);

  applied.status = "applied";
  applied.settingsPersisted = true;
  applied.completedAt = START + 20000;

  repository.record(applied, "acknowledged", START + 20000);

  const recovered = repository.recoverInterrupted(START + 30000);

  assert.equal(recovered, 2);

  assert.equal(repository.findById("pending-command").status, "cancelled");

  const interrupted = repository.findById("sent-command");

  assert.equal(interrupted.status, "unconfirmed");
  assert.equal(interrupted.reason, "backend_restarted");
  assert.equal(interrupted.attempts, 1);

  assert.equal(repository.findById("applied-command").status, "applied");

  assert.equal(
    repository.findEvents("sent-command").at(-1).eventType,
    "backend_restart",
  );

  // Recovery must be idempotent.

  assert.equal(repository.recoverInterrupted(START + 40000), 0);
});

// =====================================================
// ATOMIC COMMAND AND EVENT
// =====================================================

test("Command write rolls back when event storage fails", (t) => {
  const { db, repository } = setup(t);

  const command = createCommand();

  repository.record(command, "queued", START);

  db.exec(`
    CREATE TRIGGER simulate_event_failure
    BEFORE INSERT ON command_events
    BEGIN
      SELECT RAISE(
        ABORT,
        'Simulated command event failure'
      );
    END;
  `);

  command.status = "sent";
  command.attempts = 1;
  command.sentAt = START + 10000;

  assert.throws(
    () => repository.record(command, "sent", START + 10000),
    /Simulated command event failure/,
  );

  const stored = repository.findById(command.commandId);

  assert.equal(stored.status, "pending");
  assert.equal(stored.attempts, 0);

  assert.equal(repository.findEvents(command.commandId).length, 1);
});

// =====================================================
// DUPLICATE COMMAND ID
// =====================================================

test("Repository rejects duplicate command identifiers", (t) => {
  const { repository } = setup(t);

  const command = createCommand();

  repository.record(command, "queued", START);

  assert.throws(
    () => repository.record(command, "queued", START),
    /UNIQUE constraint failed/i,
  );

  assert.equal(repository.findEvents(command.commandId).length, 1);
});

// =====================================================
// UNKNOWN COMMAND
// =====================================================

test("Repository rejects updates to unknown commands", (t) => {
  const { repository } = setup(t);

  const command = createCommand({
    status: "sent",
    attempts: 1,
    sentAt: START + 10000,
  });

  assert.throws(
    () => repository.record(command, "sent", START + 10000),
    /Command not found/,
  );

  assert.equal(repository.findById(command.commandId), null);

  assert.deepEqual(repository.findEvents(command.commandId), []);
});
