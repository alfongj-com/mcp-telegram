/** Explicit, synthetic integration check. No Telegram or application runtime. */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { AccountCipher } from "../src/storage/crypto";
import { assertStorageSchema, createDatabase, databaseRequestOptions } from "../src/storage/database";

let stage = "initialization";

async function main() {
  // Each run owns its exact namespace; cleanup cannot touch the application schema.
  const schema = `telegram_gateway_verify_${randomBytes(8).toString("hex")}`;
  assertStorageSchema(schema);
  const sql = createDatabase(process.env.DATABASE_URL);
  const migration = (await readFile(new URL("../migrations/001_approval_outbox.sql", import.meta.url), "utf8"))
    .replaceAll("__SCHEMA__", schema).split("\n--> statement-breakpoint\n");
  const query = (text: string, parameters: unknown[] = []) => sql.query(text, parameters, databaseRequestOptions());
  try {
    stage = "migration";
    await sql.transaction(migration.map((statement) => sql.query(statement)), {
      ...databaseRequestOptions(), isolationLevel: "Serializable",
    });
    stage = "disabled-account check";
    const work = new AccountCipher("work", randomBytes(32));
    const owner = work.identityHash("subject", "synthetic-owner");
    const client = work.identityHash("client", "synthetic-client");
    const approver = work.identityHash("approver", "synthetic-owner");
    const digest = "a".repeat(64);
    const makeProposal = async (id: string, account = "work") => {
      const rows = await query(`SELECT "${schema}".create_proposal($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '5 minutes') AS accepted`,
        [account, id, owner, client, digest, work.seal("proposal", id, { text: "synthetic canary only" })]);
      return rows[0]!.accepted as boolean;
    };
    const approve = async (id: string, expected = digest, account = "work", randomId = String(BigInt(`0x${randomBytes(7).toString("hex")}`) + 1n)) => {
      const rows = await query(`SELECT "${schema}".approve_proposal($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()+interval '5 minutes') AS accepted`,
        [account, id, expected, randomUUID(), approver, digest, work.seal("approved-send", id, { synthetic: true }), randomId]);
      return rows[0]!.accepted as boolean;
    };

    assert.equal(await makeProposal(randomUUID()), false, "disabled accounts deny creation");
    stage = "concurrent-approval checks";
    await query(`UPDATE "${schema}".accounts SET enabled = true`);
    const action = randomUUID();
    assert(await makeProposal(action));
    assert.equal(await approve(action, "b".repeat(64)), false, "changed payload digest rejected");
    assert.equal(await approve(action, digest, "personal"), false, "cross-account approval rejected");
    const raced = await Promise.all(Array.from({ length: 8 }, () => approve(action)));
    assert.equal(raced.filter(Boolean).length, 1, "exactly one concurrent approval succeeds");
    assert.equal(await approve(action), false, "approval replay rejected");
    const rows = await query(`SELECT p.state AS proposal_state, o.random_id, o.receipt_ciphertext FROM "${schema}".proposals p JOIN "${schema}".outbox o USING (account,action_id) WHERE p.action_id=$1`, [action]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.proposal_state, "approved");
    assert(!String(rows[0]!.receipt_ciphertext).includes("synthetic"));

    const rollback = randomUUID();
    stage = "rollback check";
    assert(await makeProposal(rollback));
    await assert.rejects(approve(rollback, digest, "work", String(rows[0]!.random_id)));
    assert.equal((await query(`SELECT state FROM "${schema}".proposals WHERE action_id=$1`, [rollback]))[0]!.state, "pending", "outbox constraint failure rolls back consumption");
    assert(await approve(rollback));

    const declined = randomUUID();
    stage = "decline check";
    assert(await makeProposal(declined));
    assert.equal((await query(`SELECT "${schema}".decline_proposal('work',$1,$2) AS accepted`, [declined, digest]))[0]!.accepted, true);
    assert.equal(await approve(declined), false);

    const expired = randomUUID();
    stage = "expiry check";
    assert(await makeProposal(expired));
    await query(`UPDATE "${schema}".proposals SET created_at=clock_timestamp()-interval '10 minutes', expires_at=clock_timestamp()-interval '1 minute' WHERE action_id=$1`, [expired]);
    assert.equal(await approve(expired), false);

    const concurrentCreates = await Promise.all(Array.from({ length: 10 }, () => makeProposal(randomUUID(), "personal")));
    stage = "quota check";
    assert.equal(concurrentCreates.filter(Boolean).length, 6, "durable quota holds under concurrency");
    await query(`UPDATE "${schema}".outbox SET state='executing',created_at=clock_timestamp()-interval '10 minutes',expires_at=clock_timestamp()-interval '6 minutes' WHERE action_id=$1`, [action]);
    stage = "purge check";
    await query(`UPDATE "${schema}".proposals SET created_at=clock_timestamp()-interval '10 minutes',expires_at=clock_timestamp()-interval '6 minutes' WHERE action_id=$1`, [action]);
    await query(`SELECT "${schema}".purge_expired()`);
    const purged = (await query(`SELECT state,receipt_ciphertext FROM "${schema}".outbox WHERE action_id=$1`, [action]))[0]!;
    assert.equal(purged.state, "unknown", "timed-out sends must not be requeued");
    assert.equal(purged.receipt_ciphertext, null);
    assert.equal((await query(`SELECT payload_ciphertext FROM "${schema}".proposals WHERE action_id=$1`, [action]))[0]!.payload_ciphertext, null);
    stage = "tombstone retention check";
    await query(`UPDATE "${schema}".proposals SET created_at=clock_timestamp()-interval '7 days 10 minutes',expires_at=clock_timestamp()-interval '7 days 5 minutes' WHERE action_id=$1`, [rollback]);
    await query(`UPDATE "${schema}".outbox SET created_at=clock_timestamp()-interval '7 days 4 minutes',expires_at=clock_timestamp()-interval '7 days'+interval '1 minute' WHERE action_id=$1`, [rollback]);
    await query(`SELECT "${schema}".purge_expired()`);
    assert.equal((await query(`SELECT count(*)::int AS n FROM "${schema}".proposals WHERE action_id=$1`, [rollback]))[0]!.n, 1, "proposal tombstone outlives its associated outbox expiry");
    await query(`UPDATE "${schema}".outbox SET expires_at=clock_timestamp()-interval '7 days 1 minute' WHERE action_id=$1`, [rollback]);
    await query(`SELECT "${schema}".purge_expired()`);
    assert.equal((await query(`SELECT count(*)::int AS n FROM "${schema}".proposals WHERE action_id=$1`, [rollback]))[0]!.n, 0);
    console.log("[storage-check] PASS: isolation, disabled defaults, concurrent approval/replay, rollback, decline, expiry, quotas, unknown outcomes, ciphertext purge");
  } finally {
    // Clean up even if the migration committed but its response was lost. Only
    // this run's validated random namespace can be targeted, never the app schema.
    await query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    console.log("[storage-check] removed this run's synthetic test namespace");
  }
}

main().catch(() => {
  // Neon errors can embed database credentials and SQL parameter values.
  console.error(`[storage-check] FAILED at ${stage} (details withheld); no Telegram operation was attempted`);
  process.exitCode = 1;
});
