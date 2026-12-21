const ACTION_LABELS = {
  LOGIN: 'Signed in',
  LOGOUT: 'Signed out',
  DOCUMENT_VIEW: 'Viewed document',
  DOCUMENT_DOWNLOAD: 'Downloaded document',
  MEMBER_CREATE: 'Added household',
  MEMBER_UPDATE: 'Updated details',
  VEHICLE_UPDATE: 'Updated vehicle',
  VEHICLE_ADD: 'Added vehicle',
  VEHICLE_DELETE: 'Removed vehicle',
  MEMBERS_IMPORT: 'Imported members',
  MEMBERS_EXPORT: 'Exported members',
  PARKING_EXPORT: 'Exported parking report',
};

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, '\\$&');
}

class ActivityService {
  constructor(db) {
    this.db = db;
  }

  log({ user = null, action, flatNo = null, targetType = null, targetLabel = null, details = null }) {
    if (!action) return null;
    try {
      const result = this.db
        .prepare(
          `INSERT INTO activity_logs (
            user_id, username, role, flat_no, action, target_type, target_label, details, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          user?.id ?? null,
          user?.username || 'system',
          user?.role || null,
          flatNo || user?.flatNo || null,
          String(action).toUpperCase().slice(0, 40),
          targetType ? String(targetType).slice(0, 40) : null,
          targetLabel ? String(targetLabel).slice(0, 140) : null,
          details ? String(details).slice(0, 300) : null,
          new Date().toISOString(),
        );
      return Number(result.lastInsertRowid);
    } catch (error) {
      console.error('Could not record activity log:', error.message);
      return null;
    }
  }

  listLogs({ q = '', action = '', page = 1, pageSize = 25 } = {}) {
    const conditions = [];
    const params = {};

    const search = String(q || '').trim().slice(0, 80);
    if (search) {
      params.like = `%${escapeLike(search)}%`;
      conditions.push(
        `(username LIKE :like ESCAPE '\\'
          OR COALESCE(flat_no, '') LIKE :like ESCAPE '\\'
          OR COALESCE(target_label, '') LIKE :like ESCAPE '\\'
          OR COALESCE(details, '') LIKE :like ESCAPE '\\')`,
      );
    }

    const cleanAction = String(action || '').trim().toUpperCase();
    if (cleanAction && ACTION_LABELS[cleanAction]) {
      params.action = cleanAction;
      conditions.push('action = :action');
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const total = Number(
      this.db.prepare(`SELECT COUNT(*) AS total FROM activity_logs ${where}`).get(params).total,
    );
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
    const offset = (safePage - 1) * pageSize;

    const logs = this.db
      .prepare(
        `SELECT * FROM activity_logs
         ${where}
         ORDER BY created_at DESC, id DESC
         LIMIT :limit OFFSET :offset`,
      )
      .all({ ...params, limit: pageSize, offset })
      .map((row) => ({
        ...row,
        id: Number(row.id),
        action_label: ACTION_LABELS[row.action] || row.action,
      }));

    return {
      logs,
      total,
      page: safePage,
      pageSize,
      totalPages,
      filters: { q: search, action: cleanAction && ACTION_LABELS[cleanAction] ? cleanAction : '' },
    };
  }
}

module.exports = { ActivityService, ACTION_LABELS };
