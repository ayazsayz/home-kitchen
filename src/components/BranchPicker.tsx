"use client";

/** "Ordering from" choice for customers when the restaurant has more than one branch. */
export default function BranchPicker({ branches, current }: { branches: { id: string; name: string; address: string; open: boolean }[]; current: string }) {
  if (branches.length < 2) return null;
  const here = branches.find((b) => b.id === current);
  return (
    <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2 px-4 pt-3 text-sm" data-testid="branch-picker">
      <label htmlFor="branch" className="font-semibold">📍 Ordering from</label>
      <select id="branch" className="input !w-auto py-1.5 text-sm" value={current}
        onChange={(e) => {
          document.cookie = `hk_branch=${e.target.value}; path=/; max-age=31536000; samesite=lax`;
          window.location.reload();
        }}>
        {branches.map((b) => <option key={b.id} value={b.id}>{b.name}{b.open ? "" : " (closed)"}</option>)}
      </select>
      {here?.address && <span className="text-muted">{here.address}</span>}
    </div>
  );
}
