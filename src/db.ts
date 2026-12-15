import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Group = {
  id: number;
  name: string;
  role_id: string;
  channel_id: string;
  voice_channel_id: string | null;
  invite_url: string;
  start_date: string;
  last_day_posted: number;
  paused: number;
};

export type Meeting = {
  id: number;
  group_id: number;
  title: string;
  location: string;
  starts_at: number;
  handled_offset: number;
};

export type Reminder = {
  id: number;
  group_id: number;
  message: string;
  send_at: number;
};

export type DeliveryStatus = 'sending' | 'sent' | 'failed';

export const openStore = (path: string) => {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS groups (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      role_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      voice_channel_id TEXT,
      invite_url TEXT NOT NULL,
      start_date TEXT NOT NULL,
      last_day_posted INTEGER NOT NULL DEFAULT 0,
      paused INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS meetings (
      id INTEGER PRIMARY KEY,
      group_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      location TEXT NOT NULL,
      starts_at INTEGER NOT NULL,
      handled_offset INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY,
      group_id INTEGER NOT NULL,
      message TEXT NOT NULL,
      send_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deliveries (
      group_id INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      status TEXT NOT NULL,
      PRIMARY KEY (group_id, user_id)
    );
  `);
  const groupColumns = db.prepare('PRAGMA table_info(groups)').all();
  for (const [column, type] of [
    ['voice_channel_id', 'TEXT'],
    ['paused', 'INTEGER NOT NULL DEFAULT 0'],
  ]) {
    if (!groupColumns.some(({ name }) => name === column)) {
      db.exec(`ALTER TABLE groups ADD COLUMN ${column} ${type}`);
    }
  }

  return {
    groups: () => db.prepare('SELECT * FROM groups ORDER BY start_date, name').all() as Group[],
    groupByName: (name: string) =>
      db.prepare('SELECT * FROM groups WHERE name = ?').get(name) as Group | undefined,
    addGroup: (group: Omit<Group, 'id' | 'last_day_posted' | 'paused'>) => {
      db.prepare(
        'INSERT INTO groups (name, role_id, channel_id, voice_channel_id, invite_url, start_date) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        group.name,
        group.role_id,
        group.channel_id,
        group.voice_channel_id,
        group.invite_url,
        group.start_date,
      );
    },
    deleteGroup: (id: number) => {
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM meetings WHERE group_id = ?').run(id);
        db.prepare('DELETE FROM reminders WHERE group_id = ?').run(id);
        db.prepare('DELETE FROM deliveries WHERE group_id = ?').run(id);
        db.prepare('DELETE FROM groups WHERE id = ?').run(id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    setStartDate: (id: number, date: string) => {
      db.prepare('UPDATE groups SET start_date = ? WHERE id = ?').run(date, id);
    },
    setLastDayPosted: (id: number, day: number) => {
      db.prepare('UPDATE groups SET last_day_posted = ? WHERE id = ?').run(day, id);
    },
    setPaused: (id: number, paused: boolean) => {
      db.prepare('UPDATE groups SET paused = ? WHERE id = ?').run(Number(paused), id);
    },
    reminders: () => db.prepare('SELECT * FROM reminders ORDER BY send_at').all() as Reminder[],
    addReminder: (reminder: Omit<Reminder, 'id'>) => {
      db.prepare('INSERT INTO reminders (group_id, message, send_at) VALUES (?, ?, ?)').run(
        reminder.group_id,
        reminder.message,
        reminder.send_at,
      );
    },
    deleteReminder: (id: number) => {
      db.prepare('DELETE FROM reminders WHERE id = ?').run(id);
    },
    upcomingMeetings: (now: number) =>
      db
        .prepare('SELECT * FROM meetings WHERE starts_at > ? ORDER BY starts_at')
        .all(now) as Meeting[],
    addMeeting: (meeting: Omit<Meeting, 'id'>) => {
      db.prepare(
        'INSERT INTO meetings (group_id, title, location, starts_at, handled_offset) VALUES (?, ?, ?, ?, ?)',
      ).run(
        meeting.group_id,
        meeting.title,
        meeting.location,
        meeting.starts_at,
        meeting.handled_offset,
      );
    },
    setHandledOffset: (id: number, offset: number) => {
      db.prepare('UPDATE meetings SET handled_offset = ? WHERE id = ?').run(offset, id);
    },
    deleteMeeting: (id: number) => {
      db.prepare('DELETE FROM meetings WHERE id = ?').run(id);
    },
    claimDelivery: (groupId: number, userId: string) =>
      db
        .prepare("INSERT OR IGNORE INTO deliveries VALUES (?, ?, 'sending')")
        .run(groupId, userId).changes === 1,
    setDelivery: (groupId: number, userId: string, status: DeliveryStatus) => {
      db.prepare('INSERT OR REPLACE INTO deliveries VALUES (?, ?, ?)').run(groupId, userId, status);
    },
    deliveryCounts: (groupId: number) =>
      db
        .prepare(
          "SELECT COUNT(*) FILTER (WHERE status = 'sent') AS sent, COUNT(*) FILTER (WHERE status = 'failed') AS failed FROM deliveries WHERE group_id = ?",
        )
        .get(groupId) as { sent: number; failed: number },
    releaseInterruptedDeliveries: () => {
      db.exec("DELETE FROM deliveries WHERE status = 'sending'");
    },
    close: () => db.close(),
  };
};

export type Store = ReturnType<typeof openStore>;
