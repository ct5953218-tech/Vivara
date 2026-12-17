'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Notice, PageHead, RoleGate, useMe } from '@/components/Shell';
import { api, errorMessage, formatDate, type Role } from '@/lib/api';

interface StaffMember {
  id: number;
  username: string;
  display_name: string;
  roles: Role[];
  active: boolean;
  totp_enabled: boolean;
  locked: boolean;
  last_login_at: string | null;
}

const ROLES: { id: Role; label: string; help: string }[] = [
  { id: 'admin', label: 'Admin', help: 'Everything, including staff and settings' },
  { id: 'production', label: 'Production', help: 'Products, batches, print files' },
  { id: 'support', label: 'Support', help: 'Gifts, accounts, resets, replacement cards' },
  { id: 'moderator', label: 'Moderator', help: 'Reports, hiding content, suspending accounts' },
  { id: 'content', label: 'Content', help: 'Premium themes, fonts, effects, music' },
];

export default function StaffPage() {
  const me = useMe();
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [password, setPassword] = useState<{ username: string; value: string } | null>(null);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [roles, setRoles] = useState<Role[]>(['support']);

  const load = useCallback(async () => {
    try {
      setStaff((await api<{ staff: StaffMember[] }>('/staff')).staff);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await api<{ username: string; temporaryPassword: string }>('/staff', { body: { username, displayName, roles } });
      setPassword({ username: res.username, value: res.temporaryPassword });
      setOk(null);
      setUsername('');
      setDisplayName('');
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function update(member: StaffMember, change: { roles?: Role[]; active?: boolean }) {
    setError(null);
    try {
      await api(`/staff/${member.id}`, { method: 'PATCH', body: change });
      setOk(`${member.username} updated. Their open sessions were signed out.`);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function reset(member: StaffMember) {
    if (!confirm(`Reset ${member.username}? They get a new temporary password and set up their authenticator again.`)) return;
    try {
      const res = await api<{ username: string; temporaryPassword: string }>(`/staff/${member.id}/reset`, { method: 'POST' });
      setPassword({ username: res.username, value: res.temporaryPassword });
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function toggleRole(list: Role[], role: Role): Role[] {
    return list.includes(role) ? list.filter((r) => r !== role) : [...list, role];
  }

  return (
    <RoleGate roles={['admin']}>
      <PageHead title="Staff" intro="Staff accounts and roles. New staff sign in with a temporary password and set up an authenticator app." />
      <Notice kind="error">{error}</Notice>
      <Notice kind="ok">{ok}</Notice>
      {password && (
        <div className="card">
          <h2>Temporary password for {password.username}</h2>
          <p>Give it to them in person. It is shown only once; they should change it after signing in.</p>
          <div className="secret">{password.value}</div>
        </div>
      )}

      <form className="card stack" onSubmit={create}>
        <h2>Add staff member</h2>
        <div className="grid">
          <label>
            Username
            <input value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} pattern="[a-z0-9._-]{3,40}" required />
          </label>
          <label>
            Full name
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
          </label>
        </div>
        <div className="row">
          {ROLES.map((r) => (
            <label key={r.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} title={r.help}>
              <input type="checkbox" checked={roles.includes(r.id)} onChange={() => setRoles(toggleRole(roles, r.id))} />
              {r.label}
            </label>
          ))}
        </div>
        <button type="submit" disabled={roles.length === 0} style={{ alignSelf: 'flex-start' }}>
          Create account
        </button>
      </form>

      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Staff member</th>
              <th>Roles</th>
              <th>Authenticator</th>
              <th>Last sign-in</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {staff.map((s) => (
              <tr key={s.id}>
                <td>
                  {s.display_name}
                  <div className="muted mono">{s.username}</div>
                </td>
                <td>
                  <div className="row">
                    {ROLES.map((r) => (
                      <label key={r.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }} title={r.help}>
                        <input
                          type="checkbox"
                          checked={s.roles.includes(r.id)}
                          disabled={s.id === me?.id && r.id === 'admin'}
                          onChange={() => {
                            const next = toggleRole(s.roles, r.id);
                            if (next.length) update(s, { roles: next });
                          }}
                        />
                        {r.label}
                      </label>
                    ))}
                  </div>
                </td>
                <td>{s.totp_enabled ? <span className="badge good">set up</span> : <span className="badge warn">at next sign-in</span>}</td>
                <td>{formatDate(s.last_login_at)}</td>
                <td>
                  {!s.active ? <span className="badge bad">deactivated</span> : s.locked ? <span className="badge warn">locked</span> : <span className="badge good">active</span>}
                </td>
                <td>
                  {s.id !== me?.id && (
                    <div className="row">
                      <button className="secondary" onClick={() => reset(s)}>
                        Reset
                      </button>
                      <button className={s.active ? 'danger' : ''} onClick={() => update(s, { active: !s.active })}>
                        {s.active ? 'Deactivate' : 'Reactivate'}
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </RoleGate>
  );
}
