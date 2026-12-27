const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  CommandManager,
  COMMAND_TTL_MS,
} = require("../src/services/command.service");

// =====================================================
// TEST FIXTURE
// =====================================================

function createFixture() {
  let now = 1000;
  let sequence = 0;

  const manager = new CommandManager({
    clock: () => now,
    idFactory: () => `command-${++sequence}`,
  });

  function device(overrides = {}) {
    return {
      id: "Test1",
      protocolVersion: 2,
      bootId: "boot-1",
      settingsRevision: 10,
      lastUpdate: now,
      ...overrides,
    };
  }

  return {
    manager,
    device,

    advanceTime(ms) {
      now += ms;
    },
  };
}

// =====================================================
// COMMAND CREATION
// =====================================================

test("Valid command is queued as pending", () => {
  const { manager, device } = createFixture();

  const result = manager.queue(device(), {
    setpoint: 25,
  });

  assert.equal(result.ok, true);
  assert.equal(result.command.commandId, "command-1");
  assert.equal(result.command.status, "pending");
  assert.equal(result.command.expectedRevision, 10);
  assert.equal(result.command.attempts, 0);
});

test("Legacy devices and invalid commands are rejected", () => {
  const { manager, device } = createFixture();

  assert.equal(
    manager.queue(device({ protocolVersion: 1 }), { setpoint: 25 }).ok,
    false,
  );

  assert.equal(
    manager.queue(device(), {
      setpoint: 35,
    }).ok,
    false,
  );
});

test("Offline device cannot receive new commands", () => {
  const { manager, device, advanceTime } = createFixture();

  const offlineDevice = device();

  advanceTime(30_000);

  const result = manager.queue(offlineDevice, {
    setpoint: 25,
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, "Device is offline");
});

test("Only one active command is allowed per device", () => {
  const { manager, device } = createFixture();

  manager.queue(device(), {
    setpoint: 25,
  });

  const second = manager.queue(device(), {
    setpoint: 24,
  });

  assert.equal(second.ok, false);

  assert.equal(manager.getStatus("Test1").values.setpoint, 25);
});

// =====================================================
// COMMAND DELIVERY
// =====================================================

test("Retry preserves the original command ID", () => {
  const { manager, device, advanceTime } = createFixture();

  manager.queue(device(), {
    setpoint: 25,
  });

  const first = manager.nextForDevice(device());

  advanceTime(10_000);

  const second = manager.nextForDevice(device());

  assert.equal(first.commandId, second.commandId);

  assert.deepEqual(first.values, second.values);

  assert.equal(manager.getStatus("Test1").attempts, 2);
});

// =====================================================
// ACKNOWLEDGEMENT
// =====================================================

test("ACK confirms application even when persistence fails", () => {
  const { manager, device } = createFixture();

  manager.queue(device(), {
    setpoint: 25,
  });

  const sent = manager.nextForDevice(device());

  const accepted = manager.acknowledge(
    device({
      settingsRevision: 11,
    }),
    {
      commandId: sent.commandId,
      status: "applied",
      settingsPersisted: false,
    },
  );

  assert.equal(accepted, true);

  const status = manager.getStatus("Test1");

  assert.equal(status.status, "applied");
  assert.equal(status.settingsPersisted, false);

  assert.equal(manager.nextForDevice(device()), null);
});

test("Invalid ACK does not complete the command", () => {
  const { manager, device } = createFixture();

  const queued = manager.queue(device(), {
    setpoint: 25,
  });

  const ack = {
    commandId: queued.command.commandId,
    status: "applied",
    settingsPersisted: true,
  };

  // Cannot acknowledge a command before delivery.

  assert.equal(manager.acknowledge(device(), ack), false);

  manager.nextForDevice(device());

  // Incorrect command ID.

  assert.equal(
    manager.acknowledge(device(), {
      ...ack,
      commandId: "incorrect-id",
    }),
    false,
  );

  // Different boot session.

  assert.equal(manager.acknowledge(device({ bootId: "boot-2" }), ack), false);

  // Missing persistence information.

  assert.equal(
    manager.acknowledge(device(), {
      commandId: ack.commandId,
      status: "applied",
    }),
    false,
  );

  assert.equal(manager.getStatus("Test1").status, "sent");
});

test("Rejected ACK stops further delivery attempts", () => {
  const { manager, device } = createFixture();

  manager.queue(device(), {
    setpoint: 25,
  });

  const sent = manager.nextForDevice(device());

  assert.equal(
    manager.acknowledge(device(), {
      commandId: sent.commandId,
      status: "rejected",
      reason: "revision_conflict",
    }),
    true,
  );

  assert.equal(manager.getStatus("Test1").status, "rejected");

  assert.equal(manager.nextForDevice(device()), null);
});

// =====================================================
// EXPIRATION
// =====================================================

test("Sent command without ACK becomes unconfirmed and is not retried", () => {
  const { manager, device, advanceTime } = createFixture();

  manager.queue(device(), {
    setpoint: 25,
  });

  const sent = manager.nextForDevice(device());

  advanceTime(COMMAND_TTL_MS);

  assert.equal(manager.nextForDevice(device()), null);

  assert.equal(manager.getStatus("Test1").status, "unconfirmed");
  assert.equal(manager.getStatus("Test1").reason, "ack_timeout");

  assert.equal(
    manager.acknowledge(device(), {
      commandId: sent.commandId,
      status: "applied",
      settingsPersisted: true,
    }),
    false,
  );
});

// =====================================================
// CONFLICT PROTECTION
// =====================================================

test("Local settings change cancels pending remote command", () => {
  const { manager, device } = createFixture();

  manager.queue(device(), {
    setpoint: 25,
  });

  const result = manager.nextForDevice(device({ settingsRevision: 11 }));

  assert.equal(result, null);

  assert.equal(manager.getStatus("Test1").status, "cancelled");

  assert.equal(manager.getStatus("Test1").reason, "revision_changed");
});

test("Device restart prevents retry of outdated command", () => {
  const { manager, device } = createFixture();

  manager.queue(device(), {
    setpoint: 25,
  });

  manager.nextForDevice(device());

  const result = manager.nextForDevice(device({ bootId: "boot-2" }));

  assert.equal(result, null);

  assert.equal(manager.getStatus("Test1").status, "unconfirmed");

  assert.equal(manager.getStatus("Test1").reason, "boot_changed");
});

test("Revision change after delivery stops unconfirmed retry", () => {
  const { manager, device } = createFixture();

  manager.queue(device(), {
    setpoint: 25,
  });

  manager.nextForDevice(device());

  assert.equal(manager.nextForDevice(device({ settingsRevision: 11 })), null);

  assert.equal(manager.getStatus("Test1").status, "unconfirmed");
});

test("Commands are independent for each device", () => {
  const { manager, device } = createFixture();

  manager.queue(device({ id: "Living" }), { setpoint: 24 });

  manager.queue(device({ id: "Coridor" }), { setpoint: 23 });

  assert.equal(
    manager.nextForDevice(device({ id: "Living" })).values.setpoint,
    24,
  );

  assert.equal(
    manager.nextForDevice(device({ id: "Coridor" })).values.setpoint,
    23,
  );
});

test("Undelivered command expires without becoming unconfirmed", () => {
  const { manager, device, advanceTime } = createFixture();
  manager.queue(device(), { setpoint: 25 });
  advanceTime(COMMAND_TTL_MS);
  assert.equal(manager.nextForDevice(device()), null);
  const status = manager.getStatus("Test1");
  assert.equal(status.status, "expired");
  assert.equal(status.reason, null);
  assert.equal(status.attempts, 0);
});

test("ACK at deadline does not change an unconfirmed command", () => {
  const { manager, device, advanceTime } = createFixture();
  manager.queue(device(), { setpoint: 25 });
  const sent = manager.nextForDevice(device());
  advanceTime(COMMAND_TTL_MS);
  assert.equal(manager.acknowledge(device({ settingsRevision: 11 }), {
    commandId: sent.commandId,
    status: "applied",
    settingsPersisted: true,
  }), false);
  assert.equal(manager.getStatus("Test1").status, "unconfirmed");
  assert.equal(manager.getStatus("Test1").reason, "ack_timeout");
  assert.equal(manager.nextForDevice(device()), null);
});
