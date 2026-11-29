import type { OrderExportRecord } from '@shared/orders';
import { getDb } from '../db/index.js';
import { latestCloudMarks, type CloudExportState } from '../orders/cloud-state.js';
import { orderExportRepository, type ExportMark } from './order-export-repository.js';

export interface PendingCloudExport {
  record: OrderExportRecord;
  marks: ExportMark[];
  keys: string[];
}

export class OrderCloudRepository {
  localEvents(): CloudExportState['exports'] {
    const rows = getDb().prepare(`
      SELECT m.export_id, m.exported_at, order_cloud_key(o.platform, o.order_id, l.line_id) AS key
      FROM order_export_marks m JOIN order_lines l ON l.uid = m.line_uid JOIN orders o ON o.uid = l.order_uid
    `).all() as Array<{ export_id: string; exported_at: string; key: string }>;
    const events: CloudExportState['exports'] = {};
    for (const row of rows) {
      const event = events[row.export_id] ??= { exportedAt: row.exported_at, keys: [] };
      if (!event.keys.includes(row.key)) event.keys.push(row.key);
    }
    return events;
  }

  remember(repository: string, state: CloudExportState): void {
    const db = getDb();
    const insert = db.prepare(`INSERT INTO order_export_cloud_marks (repository, key, export_id, exported_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(repository, key) DO UPDATE SET
      export_id = excluded.export_id, exported_at = excluded.exported_at
      WHERE excluded.exported_at > order_export_cloud_marks.exported_at
        OR (excluded.exported_at = order_export_cloud_marks.exported_at AND excluded.export_id > order_export_cloud_marks.export_id)`);
    db.transaction(() => {
      for (const mark of latestCloudMarks(state)) insert.run(repository, mark.key, mark.exportId, mark.exportedAt);
    })();
  }

  stage(repository: string, pending: PendingCloudExport): void {
    getDb().prepare('INSERT INTO order_export_pending (export_id, repository, record, marks, keys) VALUES (?, ?, ?, ?, ?)')
      .run(pending.record.id, repository, JSON.stringify(pending.record), JSON.stringify(pending.marks), JSON.stringify(pending.keys));
  }

  pending(repository: string): PendingCloudExport[] {
    const rows = getDb().prepare('SELECT record, marks, keys FROM order_export_pending WHERE repository = ? ORDER BY rowid').all(repository) as Array<{ record: string; marks: string; keys: string }>;
    return rows.map((row) => ({ record: JSON.parse(row.record), marks: JSON.parse(row.marks), keys: JSON.parse(row.keys) }));
  }

  hasPending(id: string): boolean {
    return Boolean(getDb().prepare('SELECT 1 FROM order_export_pending WHERE export_id = ?').get(id));
  }

  finish(pending: PendingCloudExport): void {
    getDb().transaction(() => {
      if (!orderExportRepository.get(pending.record.id)) orderExportRepository.create(pending.record, pending.marks);
      if (pending.record.filesExpired) orderExportRepository.markFilesExpired(pending.record.id);
      this.discard(pending.record.id);
    })();
  }

  discard(id: string): void {
    getDb().prepare('DELETE FROM order_export_pending WHERE export_id = ?').run(id);
  }

  count(repository: string): number {
    return (getDb().prepare('SELECT COUNT(*) AS n FROM order_export_cloud_marks WHERE repository = ?').get(repository) as { n: number }).n;
  }
}

export const orderCloudRepository = new OrderCloudRepository();
