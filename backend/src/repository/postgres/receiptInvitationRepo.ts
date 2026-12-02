import { Database, isUuid } from '../../db/database';

/** A buyer's receipt link, as stored: never the token, only its digest (migration 021). */
export interface ReceiptInvitation {
  id: string;
  tenantId: string;
  batchId: string;
  importerActorId: string;
  email: string;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt?: Date;
  receiptEventId?: string;
  revokedAt?: Date;
}

interface Row {
  id: string;
  tenant_id: string;
  batch_id: string;
  importer_actor_id: string;
  email: string;
  created_by: string;
  created_at: Date;
  expires_at: Date;
  used_at: Date | null;
  receipt_event_id: string | null;
  revoked_at: Date | null;
}

const COLUMNS =
  'id, tenant_id, batch_id, importer_actor_id, email, created_by, created_at, expires_at, used_at, receipt_event_id, revoked_at';

function toInvitation(row: Row): ReceiptInvitation {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    batchId: row.batch_id,
    importerActorId: row.importer_actor_id,
    email: row.email,
    createdBy: row.created_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    usedAt: row.used_at ?? undefined,
    receiptEventId: row.receipt_event_id ?? undefined,
    revokedAt: row.revoked_at ?? undefined,
  };
}

export class PostgresReceiptInvitationRepo {
  constructor(private readonly db: Database) {}

  async create(invitation: Omit<ReceiptInvitation, 'usedAt' | 'receiptEventId' | 'revokedAt'>, tokenHash: string): Promise<ReceiptInvitation> {
    const r = await this.db.query<Row>(
      `INSERT INTO receipt_invitations (id, tenant_id, batch_id, importer_actor_id, email, token_hash, created_by, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING ${COLUMNS}`,
      [
        invitation.id,
        invitation.tenantId,
        invitation.batchId,
        invitation.importerActorId,
        invitation.email,
        tokenHash,
        invitation.createdBy,
        invitation.createdAt,
        invitation.expiresAt,
      ],
    );
    return toInvitation(r.rows[0]);
  }

  async findById(id: string): Promise<ReceiptInvitation | null> {
    if (!isUuid(id)) return null;
    const r = await this.db.query<Row>(`SELECT ${COLUMNS} FROM receipt_invitations WHERE id = $1`, [id]);
    return r.rows[0] ? toInvitation(r.rows[0]) : null;
  }

  /** The invitation a token opens, for this lot (any state — the caller decides what a spent or revoked one means). */
  async findByToken(batchId: string, tokenHash: string, forUpdate = false): Promise<ReceiptInvitation | null> {
    if (!isUuid(batchId)) return null;
    const r = await this.db.query<Row>(
      `SELECT ${COLUMNS} FROM receipt_invitations WHERE batch_id = $1 AND token_hash = $2${forUpdate ? ' FOR UPDATE' : ''}`,
      [batchId, tokenHash],
    );
    return r.rows[0] ? toInvitation(r.rows[0]) : null;
  }

  async listForBatch(batchId: string): Promise<ReceiptInvitation[]> {
    const r = await this.db.query<Row>(`SELECT ${COLUMNS} FROM receipt_invitations WHERE batch_id = $1 ORDER BY created_at DESC, id DESC`, [batchId]);
    return r.rows.map(toInvitation);
  }

  /** Revokes whatever invitation of the lot is still open (expired or not). */
  async revokeOpen(batchId: string, at: Date): Promise<ReceiptInvitation[]> {
    const r = await this.db.query<Row>(
      `UPDATE receipt_invitations SET revoked_at = $2
        WHERE batch_id = $1 AND used_at IS NULL AND revoked_at IS NULL
        RETURNING ${COLUMNS}`,
      [batchId, at],
    );
    return r.rows.map(toInvitation);
  }

  async markUsed(id: string, at: Date, receiptEventId: string): Promise<void> {
    await this.db.query('UPDATE receipt_invitations SET used_at = $2, receipt_event_id = $3 WHERE id = $1', [id, at, receiptEventId]);
  }
}
