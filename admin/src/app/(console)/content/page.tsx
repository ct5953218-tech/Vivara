'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Notice, PageHead, RoleGate } from '@/components/Shell';
import { api, errorMessage } from '@/lib/api';

interface Item {
  id: number;
  type: string;
  name: string;
  description: string;
  price: number;
  active: boolean;
  asset_key: string | null;
}

const TYPES = ['theme', 'font', 'effect', 'music', 'storage'];

export default function ContentPage() {
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [type, setType] = useState('theme');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('0');

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: Item[] }>('/premium-items')).items);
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
      await api('/premium-items', { body: { type, name, description, price: Number(price), active: false } });
      setOk(`${name} added as a draft. Activate it to show it in the app.`);
      setName('');
      setDescription('');
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function update(item: Item, change: Partial<Item>, message: string) {
    try {
      await api(`/premium-items/${item.id}`, { method: 'PATCH', body: change });
      setOk(message);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <RoleGate roles={['content']}>
      <PageHead
        title="Premium content"
        intro="Themes, fonts, effects, music and storage offered in the app's store. Files are uploaded once media storage arrives (milestone 4); prices are placeholders until pricing is decided."
      />
      <Notice kind="error">{error}</Notice>
      <Notice kind="ok">{ok}</Notice>

      <form className="card stack" onSubmit={create}>
        <h2>New item</h2>
        <div className="grid">
          <label>
            Type
            <select value={type} onChange={(e) => setType(e.target.value)}>
              {TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label>
            Price (smallest currency unit)
            <input type="number" min={0} value={price} onChange={(e) => setPrice(e.target.value)} required />
          </label>
        </div>
        <label>
          Description
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <button type="submit" style={{ alignSelf: 'flex-start' }}>
          Add as draft
        </button>
      </form>

      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Type</th>
              <th>Name</th>
              <th>Price</th>
              <th>File</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id}>
                <td>{i.type}</td>
                <td>
                  {i.name}
                  {i.description && <div className="muted">{i.description}</div>}
                </td>
                <td>
                  <button
                    className="link"
                    onClick={() => {
                      const value = window.prompt('New price', String(i.price));
                      if (value !== null && /^\d+$/.test(value)) update(i, { price: Number(value) }, `${i.name} price updated.`);
                    }}
                  >
                    {i.price.toLocaleString('en')}
                  </button>
                </td>
                <td className="muted">{i.asset_key ?? 'not uploaded'}</td>
                <td>
                  <span className={`badge ${i.active ? 'good' : ''}`}>{i.active ? 'in store' : 'draft'}</span>
                </td>
                <td>
                  <button className="secondary" onClick={() => update(i, { active: !i.active }, `${i.name} ${i.active ? 'removed from' : 'added to'} the store.`)}>
                    {i.active ? 'Remove from store' : 'Put in store'}
                  </button>
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No items yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </RoleGate>
  );
}
