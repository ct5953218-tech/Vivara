'use client';

import { useEffect, useState } from 'react';
import { Notice, PageHead } from '@/components/Shell';
import { api, errorMessage } from '@/lib/api';

interface Dashboard {
  accounts: { active: number; suspended: number; new_7_days: number };
  gifts: { in_stock: number; activated: number; awaiting_print: number; cancelled: number; flagged: number; activated_7_days: number };
  memories: { preparing: number; revealed: number; deleting: number };
  reports: { open: number };
  batches: { awaiting_print: number };
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="card stat">
      <div className="num">{value.toLocaleString('en')}</div>
      <div className="label">{label}</div>
    </div>
  );
}

export default function DashboardPage() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Dashboard>('/dashboard').then(setData).catch((e) => setError(errorMessage(e)));
  }, []);

  return (
    <>
      <PageHead title="Dashboard" intro="Today's picture of gifts, accounts and open work." />
      <Notice kind="error">{error}</Notice>
      {data && (
        <>
          <h2>Gifts</h2>
          <div className="grid">
            <Stat label="Activated in the last 7 days" value={data.gifts.activated_7_days} />
            <Stat label="Activated in total" value={data.gifts.activated} />
            <Stat label="In stock (printed, not activated)" value={data.gifts.in_stock} />
            <Stat label="Awaiting print" value={data.gifts.awaiting_print} />
          </div>
          <h2>Accounts and memories</h2>
          <div className="grid">
            <Stat label="Active accounts" value={data.accounts.active} />
            <Stat label="New accounts in 7 days" value={data.accounts.new_7_days} />
            <Stat label="Memories revealed" value={data.memories.revealed} />
            <Stat label="Memories being prepared" value={data.memories.preparing} />
          </div>
          <h2>Needs attention</h2>
          <div className="grid">
            <Stat label="Open reports" value={data.reports.open} />
            <Stat label="Flagged gift codes" value={data.gifts.flagged} />
            <Stat label="Batches awaiting print" value={data.batches.awaiting_print} />
            <Stat label="Memories in deletion notice" value={data.memories.deleting} />
          </div>
        </>
      )}
    </>
  );
}
