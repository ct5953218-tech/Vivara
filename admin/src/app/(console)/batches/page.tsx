'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Notice, PageHead, RoleGate } from '@/components/Shell';
import { api, errorMessage, formatDate } from '@/lib/api';

interface Product {
  id: number;
  name: string;
  theme: string;
  active: boolean;
}

interface Batch {
  id: number;
  product: string;
  theme: string;
  quantity: number;
  status: 'created' | 'printed' | 'cancelled';
  created_by: string;
  created_at: string;
  activated: number;
  export_available: boolean;
}

const STATUS_BADGE = { created: 'warn', printed: 'good', cancelled: 'bad' } as const;

export default function BatchesPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [theme, setTheme] = useState('');
  const [productId, setProductId] = useState('');
  const [quantity, setQuantity] = useState('100');

  const load = useCallback(async () => {
    try {
      const [p, b] = await Promise.all([api<{ products: Product[] }>('/products'), api<{ batches: Batch[] }>('/batches')]);
      setProducts(p.products);
      setBatches(b.batches);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function run(action: () => Promise<unknown>, message: string) {
    setError(null);
    setOk(null);
    try {
      await action();
      setOk(message);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function addProduct(e: FormEvent) {
    e.preventDefault();
    run(() => api('/products', { body: { name, theme } }), `Added ${name} · ${theme}`).then(() => {
      setName('');
      setTheme('');
    });
  }

  function createBatch(e: FormEvent) {
    e.preventDefault();
    run(
      () => api('/batches', { body: { productId: Number(productId), quantity: Number(quantity) } }),
      'Batch created. Download the print file, then mark it printed once the gifts are made.',
    );
  }

  return (
    <RoleGate roles={['production']}>
      <PageHead
        title="Products & batches"
        intro="Create batches of signed codes for printing. The print file holds the activation codes and can be downloaded only until the batch is marked printed."
      />
      <Notice kind="error">{error}</Notice>
      <Notice kind="ok">{ok}</Notice>

      <div className="grid">
        <form className="card stack" onSubmit={createBatch}>
          <h2>New batch</h2>
          <label>
            Product and theme
            <select value={productId} onChange={(e) => setProductId(e.target.value)} required>
              <option value="">Choose…</option>
              {products
                .filter((p) => p.active)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.theme}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Quantity (1–100,000)
            <input type="number" min={1} max={100000} value={quantity} onChange={(e) => setQuantity(e.target.value)} required />
          </label>
          <button type="submit">Create batch</button>
        </form>

        <form className="card stack" onSubmit={addProduct}>
          <h2>New product or theme</h2>
          <label>
            Product
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Acrylic keychain" required />
          </label>
          <label>
            Theme
            <input value={theme} onChange={(e) => setTheme(e.target.value)} placeholder="Love" required />
          </label>
          <button type="submit" className="secondary">
            Add product
          </button>
        </form>
      </div>

      <div className="card">
        <h2>Batches</h2>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Product</th>
              <th>Quantity</th>
              <th>Activated</th>
              <th>Status</th>
              <th>Created</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.id}>
                <td>{b.id}</td>
                <td>
                  {b.product} · {b.theme}
                </td>
                <td>{b.quantity.toLocaleString('en')}</td>
                <td>{b.activated.toLocaleString('en')}</td>
                <td>
                  <span className={`badge ${STATUS_BADGE[b.status]}`}>{b.status === 'created' ? 'awaiting print' : b.status}</span>
                </td>
                <td className="muted">
                  {formatDate(b.created_at)}
                  <br />
                  {b.created_by.replace('staff:', '')}
                </td>
                <td>
                  <div className="row">
                    {b.export_available && (
                      <a className="button secondary" href={`/api/admin/batches/${b.id}/export.csv`}>
                        Print file
                      </a>
                    )}
                    {b.status === 'created' && (
                      <button
                        onClick={() => {
                          if (confirm('Mark as printed? The print file with activation codes will be deleted and the gifts go on sale.'))
                            run(() => api(`/batches/${b.id}/printed`, { method: 'POST' }), `Batch ${b.id} is on sale.`);
                        }}
                      >
                        Mark printed
                      </button>
                    )}
                    {b.status !== 'cancelled' && (
                      <button
                        className="danger"
                        onClick={() => {
                          if (confirm(`Cancel batch ${b.id}? None of its unactivated gifts can ever be activated.`))
                            run(() => api(`/batches/${b.id}/cancel`, { method: 'POST' }), `Batch ${b.id} cancelled.`);
                        }}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {batches.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  No batches yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2>Products</h2>
        <table>
          <thead>
            <tr>
              <th>Product</th>
              <th>Theme</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{p.theme}</td>
                <td>
                  <span className={`badge ${p.active ? 'good' : ''}`}>{p.active ? 'active' : 'retired'}</span>
                </td>
                <td>
                  <button
                    className="secondary"
                    onClick={() =>
                      run(() => api(`/products/${p.id}`, { method: 'PATCH', body: { active: !p.active } }), `${p.name} · ${p.theme} updated.`)
                    }
                  >
                    {p.active ? 'Retire' : 'Reactivate'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </RoleGate>
  );
}
