import { Actor } from '../src/domain/types';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../src/errors';
import { asAttacker, createActor, createTenant, harvestedLot, sampleBatch, step, TestDb, useTestDatabase } from './helpers/testDb';

const getDb = useTestDatabase();

async function world(t: TestDb) {
  const tenant = await createTenant(t);
  const farmer = await createActor(t, tenant, 'FARMER');
  const otherFarmer = await createActor(t, tenant, 'FARMER');
  const processor = await createActor(t, tenant, 'PROCESSOR');
  const inspector = await createActor(t, tenant, 'INSPECTOR');
  const admin = await createActor(t, tenant, 'ADMIN');
  return { tenant, farmer, otherFarmer, processor, inspector, admin };
}

describe('StatsService (aggregated in SQL)', () => {
  it('computes overview, by-stage, by-day and by-origin for one tenant only', async () => {
    const t = getDb();
    const { tenant, farmer, admin, processor } = await world(t);
    const svc = t.ctx.supplyChainService;

    const a = await svc.createBatch(farmer, { ...sampleBatch, origin: 'Lâm Đồng' });
    const b = await svc.createBatch(farmer, { ...sampleBatch, origin: 'Lâm Đồng' });
    const c = await svc.createBatch(farmer, { ...sampleBatch, origin: 'Đắk Lắk' });
    await svc.recordEvent(farmer, { batchId: a.id, stage: 'HARVEST', location: 'x', assignNextTo: processor.id });
    await step(t, farmer, c.id, 'HARVEST', { location: 'x', assignNextTo: processor });
    // Packed straight away → STAGE_SKIPPED (PROCESSING and the inspection); handed on, not yet accepted.
    const distributor = await createActor(t, tenant, 'DISTRIBUTOR');
    await svc.recordEvent(processor, { batchId: c.id, stage: 'PACKAGING', location: 'x', data: { packageType: 'BAG_60KG', packageCount: 10 }, assignNextTo: distributor.id });
    await svc.recallBatch(admin, b.id, 'test');

    // Noise in another tenant must not leak into any number.
    const elsewhere = await createTenant(t);
    await harvestedLot(t, await createActor(t, elsewhere, 'FARMER'), await createActor(t, elsewhere, 'PROCESSOR'));

    const stats = t.ctx.statsService;
    expect(await stats.overview(farmer.tenantId)).toEqual({
      totalBatches: 3,
      activeBatches: 2,
      recalledBatches: 1,
      // a: HARVEST + its pending hand-over; c: HARVEST, hand-over, acceptance, PACKAGING, its
      // pending hand-over; b: the RECALL — all ledger events.
      totalEvents: 8,
      anomalyCount: 1,
      openAnomalyCount: 1,
    });

    const byStage = await stats.byStage(farmer.tenantId);
    expect(byStage.find((s) => s.stage === 'HARVEST')?.count).toBe(2);
    expect(byStage.find((s) => s.stage === 'PACKAGING')?.count).toBe(1);
    // Stage records only (custody events don't count), stages in display order.
    expect(byStage.map((s) => s.stage)).toEqual(['HARVEST', 'PACKAGING']);

    const today = new Date().toISOString().slice(0, 10);
    expect(await stats.byDay(farmer.tenantId)).toEqual([{ date: today, count: 3 }]);

    expect(await stats.byOrigin(farmer.tenantId)).toEqual([
      { origin: 'Lâm Đồng', batchCount: 2, anomalyCount: 0 },
      { origin: 'Đắk Lắk', batchCount: 1, anomalyCount: 1 },
    ]);
  });

  it('flags batches with no activity for days as stalled — never recalled, finished or in-transit ones', async () => {
    const t = getDb();
    const { farmer, admin, processor } = await world(t);
    const svc = t.ctx.supplyChainService;

    const stuck = await svc.createBatch(farmer, sampleBatch);
    await step(t, farmer, stuck.id, 'HARVEST', { assignNextTo: processor });
    const fresh = await svc.createBatch(farmer, sampleBatch);
    const recalled = await svc.createBatch(farmer, sampleBatch);
    await svc.recallBatch(admin, recalled.id, 'x');
    const untouched = await svc.createBatch(farmer, sampleBatch);
    // Handed over and never answered: not "stalled" but an overdue hand-over.
    const waiting = await svc.createBatch(farmer, sampleBatch);
    await svc.recordEvent(farmer, { batchId: waiting.id, stage: 'HARVEST', location: 'x', assignNextTo: processor.id });

    // Age everything except `fresh` past the threshold, bypassing the append-only ledger guard as the owner.
    const client = await t.ownerPool.connect();
    try {
      await client.query('SET session_replication_role = replica');
      await client.query("UPDATE trace_events SET timestamp = now() - interval '5 days', occurred_at = now() - interval '5 days'");
      await client.query("UPDATE batches SET created_at = now() - interval '6 days' WHERE id <> $1", [fresh.id]);
      await client.query("UPDATE transfers SET created_at = now() - interval '3 days'");
    } finally {
      await client.query('RESET session_replication_role');
      client.release();
    }

    const attention = await t.ctx.statsService.attention(farmer.tenantId);
    expect(attention.stalledBatches.map((b) => b.id)).toEqual([untouched.id, stuck.id]);
    expect(attention.stalledCount).toBe(2);
    expect(attention.stalledBatches[1].lastEventAt).toBeInstanceOf(Date);
    // stuck's hand-over was answered; only waiting's is still pending after 3 days.
    expect(attention.overdueTransferCount).toBe(1);

  });

  it('filters the batch list by current stage, with NONE for not-yet-started batches', async () => {
    const t = getDb();
    const { farmer, processor } = await world(t);
    const svc = t.ctx.supplyChainService;
    const harvested = await svc.createBatch(farmer, sampleBatch);
    await svc.recordEvent(farmer, { batchId: harvested.id, stage: 'HARVEST', location: 'x', assignNextTo: processor.id });
    const notStarted = await svc.createBatch(farmer, sampleBatch);

    const byStage = await svc.listBatchesPage(farmer, { page: 1, pageSize: 10, stage: 'HARVEST' });
    expect(byStage.items.map((b) => b.id)).toEqual([harvested.id]);
    const none = await svc.listBatchesPage(farmer, { page: 1, pageSize: 10, stage: 'NONE' });
    expect(none.items.map((b) => b.id)).toEqual([notStarted.id]);
  });
});

describe('AdminService', () => {
  it('scopes notifications: oversight roles see the tenant, others only batches they are involved in', async () => {
    const t = getDb();
    const { farmer, otherFarmer, inspector, admin } = await world(t);
    const svc = t.ctx.supplyChainService;
    const farmersBatch = await svc.createBatch(farmer, sampleBatch);
    const othersBatch = await svc.createBatch(otherFarmer, sampleBatch);
    await svc.recallBatch(admin, farmersBatch.id, 'mine');
    await svc.recallBatch(admin, othersBatch.id, 'theirs');

    const forFarmer = await t.ctx.adminService.listNotifications(20, farmer);
    expect(forFarmer.map((n) => n.batchId)).toEqual([farmersBatch.id]);

    const forInspector = await t.ctx.adminService.listNotifications(20, inspector);
    expect(new Set(forInspector.map((n) => n.batchId))).toEqual(new Set([farmersBatch.id, othersBatch.id]));
  });

  it('applies the limit AFTER the visibility filter (a busy tenant cannot starve my feed)', async () => {
    const t = getDb();
    const { farmer, otherFarmer, admin } = await world(t);
    const svc = t.ctx.supplyChainService;
    const mine = await svc.createBatch(farmer, sampleBatch);
    await svc.recallBatch(admin, mine.id, 'mine');
    for (let i = 0; i < 5; i++) {
      const other = await svc.createBatch(otherFarmer, sampleBatch);
      await svc.recallBatch(admin, other.id, `other ${i}`);
    }
    const feed = await t.ctx.adminService.listNotifications(2, farmer);
    expect(feed.map((n) => n.batchId)).toEqual([mine.id]);
  });

  it('returns an actor detail with the batches they created, hold, or touched', async () => {
    const t = getDb();
    const { farmer, otherFarmer, processor, admin } = await world(t);
    const svc = t.ctx.supplyChainService;
    const created = await svc.createBatch(farmer, sampleBatch);
    await step(t, farmer, created.id, 'HARVEST', { assignNextTo: processor }); // handed over and accepted
    await svc.createBatch(otherFarmer, sampleBatch); // unrelated to the processor

    const detail = await t.ctx.adminService.getActorDetail(processor.id, admin);
    expect(detail.batches.map((b) => b.id)).toEqual([created.id]); // via current custody
    expect(detail.actor.email).toBe(processor.email); // ADMIN sees emails

    const asFarmer = await t.ctx.adminService.getActorDetail(processor.id, farmer);
    expect(asFarmer.actor.email).toBeUndefined(); // redacted for non-admins
  });

  it('changes role/status within the tenant only, with self-protection', async () => {
    const t = getDb();
    const { farmer, admin } = await world(t);
    const outsider = await createActor(t, await createTenant(t), 'FARMER');
    const admins = t.ctx.adminService;

    await expect(admins.setActorRole(admin, farmer.id, 'DISTRIBUTOR')).resolves.toMatchObject({ role: 'DISTRIBUTOR' });
    await expect(admins.setActorRole(admin, admin.id, 'FARMER')).rejects.toThrow(ForbiddenError);
    await expect(admins.setActorStatus(admin, admin.id, false)).rejects.toThrow(ForbiddenError);
    await expect(admins.setActorStatus(admin, outsider.id, false)).rejects.toThrow(NotFoundError);
    await expect(admins.setActorRole(admin, outsider.id, 'ADMIN')).rejects.toThrow(NotFoundError);
  });

  describe('closing an alert (migration 020)', () => {
    const why = { resolution: 'EXPLAINED' as const, reason: 'Ghi trùng do mất sóng, đã đối chiếu phiếu cân gốc' };

    /** The mill records PROCESSING twice — a DUPLICATE_STAGE alert on the second, recorded by `w.processor`. */
    async function duplicate(t: TestDb, w: Awaited<ReturnType<typeof world>>) {
      const batch = await t.ctx.supplyChainService.createBatch(w.farmer, sampleBatch);
      await step(t, w.farmer, batch.id, 'HARVEST', { assignNextTo: w.processor });
      await step(t, w.processor, batch.id, 'PROCESSING');
      await step(t, w.processor, batch.id, 'PROCESSING');
      const [anomaly] = (await t.ctx.adminService.listAnomalies(w.admin, { page: 1, pageSize: 10 })).items;
      expect(anomaly).toMatchObject({ type: 'DUPLICATE_STAGE' });
      return { batch, anomaly };
    }

    it('takes a reason, writes it into the hash chain, and closes only once', async () => {
      const t = getDb();
      const w = await world(t);
      const { tenant, admin } = w;
      const reviewer = await createActor(t, tenant, 'ADMIN');
      const { batch, anomaly } = await duplicate(t, w);

      const resolved = await t.ctx.adminService.resolveAnomaly(reviewer, anomaly.id, why);
      expect(resolved).toMatchObject({ resolved: true, resolvedBy: reviewer.id, resolution: 'EXPLAINED', resolutionReason: why.reason });
      expect(resolved.resolveEventId).toBeDefined();
      await expect(t.ctx.adminService.resolveAnomaly(reviewer, anomaly.id, why)).rejects.toThrow(ConflictError);

      const trace = await t.ctx.traceService.trace(batch.id, 'forward', reviewer);
      const last = trace.events[trace.events.length - 1];
      expect(last).toMatchObject({ id: resolved.resolveEventId, kind: 'ANOMALY_RESOLVED', actorId: reviewer.id, stage: 'PROCESSING' });
      expect(last.data).toMatchObject({ anomalyId: anomaly.id, anomalyType: 'DUPLICATE_STAGE', resolution: 'EXPLAINED', reason: why.reason });
      expect(trace.isValid).toBe(true);

      const open = await t.ctx.adminService.listAnomalies(admin, { page: 1, pageSize: 10, resolved: false });
      expect(open.total).toBe(0);

      // The consumer sees that there was an alert and that it was explained — not the reason itself.
      const pub = await t.ctx.traceService.publicTrace(batch.id);
      expect(pub).toMatchObject({ hasAnomalies: false, anomalySummary: { total: 1, open: 0, resolved: 1 } });
      const step = pub.journey.find((s) => s.kind === 'ANOMALY_RESOLVED');
      expect(step?.details).toEqual({ anomalyType: 'DUPLICATE_STAGE', resolution: 'EXPLAINED' });
    });

    it('refuses a missing or too-short reason', async () => {
      const t = getDb();
      const w = await world(t);
      const { tenant, admin } = w;
      const reviewer = await createActor(t, tenant, 'ADMIN');
      const { anomaly } = await duplicate(t, w);
      await expect(t.ctx.adminService.resolveAnomaly(reviewer, anomaly.id, { resolution: 'FALSE_POSITIVE', reason: '' })).rejects.toThrow(ValidationError);
      await expect(t.ctx.adminService.resolveAnomaly(reviewer, anomaly.id, { resolution: 'FALSE_POSITIVE', reason: '   ok, fine   ' })).rejects.toThrow(
        ValidationError,
      );
      expect((await t.ctx.adminService.listAnomalies(admin, { page: 1, pageSize: 10, resolved: false })).total).toBe(1);
    });

    it('whoever recorded the flagged event cannot close the alert on it', async () => {
      const t = getDb();
      const w = await world(t);
      const { anomaly } = await duplicate(t, w);
      // The mill's recorder is later made an admin: still not the one to close an alert on their own record.
      const promoted = await t.ctx.adminService.setActorRole(w.admin, w.processor.id, 'ADMIN');
      await expect(t.ctx.adminService.resolveAnomaly(promoted, anomaly.id, why)).rejects.toThrow(ForbiddenError);
    });

    it('works on a recalled lot too — closing an alert is about the record, not the goods', async () => {
      const t = getDb();
      const w = await world(t);
      const { tenant, admin } = w;
      const reviewer = await createActor(t, tenant, 'ADMIN');
      const { batch, anomaly } = await duplicate(t, w);
      await t.ctx.supplyChainService.recallBatch(admin, batch.id, 'test');
      await expect(t.ctx.adminService.resolveAnomaly(reviewer, anomaly.id, why)).resolves.toMatchObject({ resolved: true });
      // ...but the recalled lot still takes no ordinary event.
      await expect(
        t.ctx.supplyChainService.recordEvent(w.processor, { batchId: batch.id, stage: 'PROCESSING', location: 'x', data: { method: 'WET' } }),
      ).rejects.toThrow();
    });

    it('the database refuses a resolution without its ledger event, and any change once resolved', async () => {
      const t = getDb();
      const w = await world(t);
      const { tenant } = w;
      const reviewer = await createActor(t, tenant, 'ADMIN');
      const { anomaly } = await duplicate(t, w);
      const asApp = (sql: string, params: unknown[]) => t.db.withTenant(tenant.id, () => t.db.query(sql, params));

      await expect(
        asApp('UPDATE anomalies SET resolved = true, resolved_by = $2, resolved_at = now() WHERE id = $1', [anomaly.id, reviewer.id]),
      ).rejects.toThrow(/ledger event|resolution/);
      const resolved = await t.ctx.adminService.resolveAnomaly(reviewer, anomaly.id, why);
      await expect(asApp("UPDATE anomalies SET resolution_reason = 'rewritten afterwards, quietly' WHERE id = $1", [anomaly.id])).rejects.toThrow(
        /already resolved/,
      );
      expect(resolved.resolutionReason).toBe(why.reason);
    });
  });

  describe('integrity scan', () => {
    async function twoBatches(t: TestDb) {
      const w = await world(t);
      const svc = t.ctx.supplyChainService;
      const edited = await svc.createBatch(w.farmer, { ...sampleBatch, productName: 'edited' });
      const truncated = await svc.createBatch(w.farmer, { ...sampleBatch, productName: 'truncated' });
      const clean = await svc.createBatch(w.farmer, { ...sampleBatch, productName: 'clean' });
      for (const b of [edited, truncated, clean]) {
        await step(t, w.farmer, b.id, 'HARVEST', { location: 'x', assignNextTo: w.processor });
        await step(t, w.processor, b.id, 'PROCESSING', { location: 'y' });
      }
      return { ...w, edited, truncated, clean };
    }

    it('flags an edited chain and a truncated chain, but not a clean one — and is idempotent', async () => {
      const t = getDb();
      const { admin, edited, truncated } = await twoBatches(t);
      await asAttacker(t, "UPDATE trace_events SET notes = 'forged' WHERE batch_id = $1 AND sequence_number = 0", [edited.id]);
      await asAttacker(t, 'DELETE FROM trace_events WHERE batch_id = $1 AND sequence_number = 1', [truncated.id]);

      const flagged = await t.ctx.adminService.scanForTamperedChains();
      expect(new Set(flagged.map((a) => a.batchId))).toEqual(new Set([edited.id, truncated.id]));
      expect(flagged.every((a) => a.type === 'CHAIN_TAMPERED' && a.severity === 'CRITICAL')).toBe(true);

      // Running again (another replica booting, or the admin button) adds nothing.
      expect(await t.ctx.adminService.scanForTamperedChains()).toHaveLength(0);
      // Concurrent scans can't double-report either (unique partial index).
      await Promise.all([t.ctx.adminService.scanForTamperedChains(), t.ctx.adminService.scanForTamperedChains()]);
      const open = await t.ctx.adminService.listAnomalies(admin, { page: 1, pageSize: 50, resolved: false });
      expect(open.items.filter((a) => a.type === 'CHAIN_TAMPERED')).toHaveLength(2);
    });

    it('re-flags a still-broken chain after its previous alert was resolved', async () => {
      const t = getDb();
      const { admin, edited } = await twoBatches(t);
      await asAttacker(t, "UPDATE trace_events SET location = 'forged' WHERE batch_id = $1", [edited.id]);
      const [first] = await t.ctx.adminService.scanForTamperedChains();
      await t.ctx.adminService.resolveAnomaly(admin, first.id, { resolution: 'CORRECTED', reason: 'Đã khôi phục dữ liệu từ bản sao lưu' });
      expect(await t.ctx.adminService.scanForTamperedChains()).toHaveLength(1);
    });

    it('limits the on-demand scan to the requesting tenant', async () => {
      const t = getDb();
      const mine = await twoBatches(t);
      const theirs = await twoBatches(t);
      await asAttacker(t, "UPDATE trace_events SET location = 'forged' WHERE batch_id = $1", [theirs.edited.id]);

      expect(await t.ctx.adminService.scanForTamperedChains(mine.tenant.id)).toHaveLength(0);
      expect(await t.ctx.adminService.scanForTamperedChains(theirs.tenant.id)).toHaveLength(1);
    });
  });
});
