'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { when } from '@/lib/format';

async function api(path, options = {}) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (data.session?.access_token || '') },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'Request failed (' + res.status + ')');
  return json;
}

// Easy-to-read password: no 0/O or 1/l/I
function makePassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const a = new Uint32Array(10);
  crypto.getRandomValues(a);
  return Array.from(a, (n) => chars[n % chars.length]).join('');
}

const blank = { full_name: '', email: '', password: '', role: 'staff' };

export default function AdminUsers({ myId }) {
  const [users, setUsers] = useState(null);
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState({ text: '', bad: false });
  const [shared, setShared] = useState(null); // { email, password } to hand over once
  const [pwFor, setPwFor] = useState(null);   // user id whose password is being reset
  const [newPw, setNewPw] = useState('');
  const [editFor, setEditFor] = useState(null);
  const [editName, setEditName] = useState('');

  const say = (text, bad = false) => setMsg({ text, bad });

  const load = useCallback(async () => {
    try { setUsers((await api('/api/admin/users')).users); }
    catch (e) { say(e.message, true); setUsers([]); }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function create(e) {
    e.preventDefault();
    setBusy(true);
    say('');
    try {
      await api('/api/admin/users', { method: 'POST', body: JSON.stringify(form) });
      setShared({ email: form.email.trim().toLowerCase(), password: form.password });
      say(`Login created for ${form.full_name.trim()}.`);
      setForm(blank);
      load();
    } catch (err) { say(err.message, true); }
    setBusy(false);
  }

  async function patch(u, body, done) {
    try {
      await api('/api/admin/users/' + u.id, { method: 'PATCH', body: JSON.stringify(body) });
      say(done);
      load();
      return true;
    } catch (err) { say(err.message, true); return false; }
  }

  async function savePassword(u) {
    if (await patch(u, { password: newPw }, `Password changed for ${u.full_name || u.email}.`)) {
      setShared({ email: u.email, password: newPw });
      setPwFor(null);
      setNewPw('');
    }
  }

  async function saveName(u) {
    if (await patch(u, { full_name: editName }, 'Name updated.')) setEditFor(null);
  }

  const set = (k) => (e) => setForm((p) => ({ ...p, [k]: e.target.value }));

  return (
    <section className="band" style={{ borderBottom: '1px solid var(--line)' }}>
      <div className="wrap">
        <div className="head"><h2>Manage users</h2></div>

        <form className="slip" style={{ borderTopColor: 'var(--hero)' }} onSubmit={create} noValidate>
          <div className="k">Add a new login</div>
          <div className="grid">
            <div className="f"><label htmlFor="u_name">Full name <i>*</i></label><input id="u_name" value={form.full_name} onChange={set('full_name')} placeholder="e.g. Ramesh Yadav" /></div>
            <div className="f"><label htmlFor="u_email">Email <i>*</i></label><input id="u_email" type="email" value={form.email} onChange={set('email')} placeholder="name@teakay.biz" /></div>
            <div className="f"><label htmlFor="u_pw">Password <i>*</i></label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input id="u_pw" value={form.password} onChange={set('password')} placeholder="At least 8 characters" />
                <button type="button" onClick={() => setForm((p) => ({ ...p, password: makePassword() }))}>Generate</button>
              </div></div>
            <div className="f"><label htmlFor="u_role">Role</label>
              <select id="u_role" value={form.role} onChange={set('role')}>
                <option value="staff">Staff: scan and enter stock</option>
                <option value="admin">Admin: also delete entries and manage users</option>
              </select></div>
          </div>
          <div className="acts"><button className="primary" style={{ background: 'var(--hero)' }} disabled={busy}>{busy ? 'Creating…' : 'Create login'}</button></div>
        </form>

        {msg.text && <p className={msg.bad ? 'err' : 'note'} style={{ fontSize: 15 }}>{msg.text}</p>}

        {shared && (
          <div className="bal" style={{ alignItems: 'center', justifyContent: 'space-between', maxWidth: 760 }}>
            <div><span className="k">Share these sign-in details with the person (shown only once)</span>
              <div style={{ fontWeight: 600, marginTop: 4 }}>Email: {shared.email}<br />Password: <code style={{ fontSize: 18 }}>{shared.password}</code></div></div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={() => navigator.clipboard?.writeText(`Stock register login\nWebsite: ${location.origin}\nEmail: ${shared.email}\nPassword: ${shared.password}`).then(() => say('Copied. Paste it into WhatsApp or SMS.'), () => say('Copy failed. Note it down instead.', true))}>Copy</button>
              <button type="button" onClick={() => setShared(null)}>Done</button>
            </div>
          </div>
        )}

        <h3 style={{ margin: '28px 0 10px', fontSize: 20 }}>All logins</h3>
        {users === null ? <div className="empty">Loading users…</div> : !users.length ? <div className="empty">No users found.</div> : (
          <div className="scroll">
            <table className="stack">
              <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Actions</th></tr></thead>
              <tbody>
                {users.map((u) => {
                  const me = u.id === myId;
                  return (
                    <tr key={u.id} style={u.active ? null : { opacity: 0.6 }}>
                      <td data-l="Name">
                        {editFor === u.id ? (
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input style={{ minHeight: 36, padding: '0 8px', border: '1px solid var(--line)', borderRadius: 8 }} value={editName} onChange={(e) => setEditName(e.target.value)} aria-label="New name" />
                            <button type="button" className="sm" onClick={() => saveName(u)}>Save</button>
                          </div>
                        ) : (<><b>{u.full_name || '—'}</b>{me ? ' (you)' : ''}</>)}
                      </td>
                      <td data-l="Email">{u.email}</td>
                      <td data-l="Role">
                        <select value={u.role} disabled={me} aria-label={'Role for ' + u.email}
                          style={{ minHeight: 36, borderRadius: 8, border: '1px solid var(--line)', background: 'var(--bg)', color: 'var(--ink)' }}
                          onChange={(e) => patch(u, { role: e.target.value }, `${u.full_name || u.email} is now ${e.target.value}.`)}>
                          <option value="staff">Staff</option><option value="admin">Admin</option>
                        </select>
                      </td>
                      <td data-l="Status">{u.active ? 'Active' : <span className="low">Turned off</span>}</td>
                      <td data-l="Last sign-in" style={{ whiteSpace: 'nowrap' }}>{u.last_sign_in_at ? when(u.last_sign_in_at) : 'Never'}</td>
                      <td data-l="Actions">
                        {pwFor === u.id ? (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <input style={{ minHeight: 36, padding: '0 8px', border: '1px solid var(--line)', borderRadius: 8, width: 140 }} value={newPw} onChange={(e) => setNewPw(e.target.value)} aria-label="New password" />
                            <button type="button" className="sm" onClick={() => setNewPw(makePassword())}>Generate</button>
                            <button type="button" className="sm" onClick={() => savePassword(u)}>Save</button>
                            <button type="button" className="sm" onClick={() => setPwFor(null)}>Cancel</button>
                          </div>
                        ) : (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button type="button" className="sm" onClick={() => { setEditFor(u.id); setEditName(u.full_name); }}>Rename</button>
                            <button type="button" className="sm" onClick={() => { setPwFor(u.id); setNewPw(makePassword()); }}>Reset password</button>
                            {!me && (u.active
                              ? <button type="button" className="sm danger" onClick={() => patch(u, { active: false }, `${u.full_name || u.email} can no longer sign in.`)}>Turn off</button>
                              : <button type="button" className="sm" onClick={() => patch(u, { active: true }, `${u.full_name || u.email} can sign in again.`)}>Turn on</button>)}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="note">Turning a login off blocks sign-in but keeps all their past entries in the log. Someone already signed in is blocked when their session refreshes (within about an hour).</p>
      </div>
    </section>
  );
}
