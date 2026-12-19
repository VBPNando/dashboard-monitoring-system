import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { apiFetch } from '../api';
import { ENGINE_META, STATUS, type Connection, type SlaStat } from '../types';
import { fmtBytes, fmtDur, fmtNum } from '../format';

type Unit = '%' | 'ms' | 'B/s' | '°C' | '' | 'qps';
interface SourceReport {
  id: string;
  name: string;
  engine: Connection['engine'];
  engineLabel: string;
  host: string;
  coveragePct: number;
  rows: { label: string; unit: Unit; avg: number | null; max: number | null }[];
  totals: { label: string; value: number | null }[];
  alerts: {
    critical: number;
    warning: number;
    downtimeMs: number;
    list: { id: string; rule: string; severity: 'critical' | 'warning'; title: string; message: string | null; start: number; end: number | null; durationMs: number }[];
  };
  sla?: SlaStat;
  slaTarget?: number;
  incidents?: { id: number; start: number; end: number | null; reason: string | null; durationMs: number; ongoing: boolean }[];
}
interface Report {
  from: number;
  to: number;
  generatedAt: number;
  sources: SourceReport[];
}

type Preset = 'today' | 'yesterday' | '7d' | '30d' | 'month' | 'prevMonth' | 'custom';
const PRESETS: { key: Preset; label: string }[] = [
  { key: 'today', label: 'Hari ini' },
  { key: 'yesterday', label: 'Kemarin' },
  { key: '7d', label: '7 hari' },
  { key: '30d', label: '30 hari' },
  { key: 'month', label: 'Bulan ini' },
  { key: 'prevMonth', label: 'Bulan lalu' },
  { key: 'custom', label: 'Pilih tanggal' },
];
const PRESET_TITLE: Record<Preset, string> = {
  today: 'Hari ini',
  yesterday: 'Kemarin',
  '7d': '7 hari terakhir',
  '30d': '30 hari terakhir',
  month: 'Bulan ini',
  prevMonth: 'Bulan lalu',
  custom: 'Rentang pilihan',
};

const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Periode dihitung dari `anchor` (waktu "sekarang" yang dibekukan), BUKAN Date.now() di tiap render.
 * Dulu "sekarang" dihitung ulang setiap kali halaman digambar ulang (tiap detik karena data live),
 * sehingga alamat laporan selalu berubah → laporan dimuat ulang terus → tampilan berkedip.
 */
function periodOf(p: Preset, customFrom: string, customTo: string, anchor: number): [number, number] {
  const now = new Date(anchor);
  const today = day0(now).getTime();
  switch (p) {
    case 'today':
      return [today, anchor];
    case 'yesterday':
      return [today - 86400_000, today];
    case '7d':
      return [anchor - 7 * 86400_000, anchor];
    case '30d':
      return [anchor - 30 * 86400_000, anchor];
    case 'month':
      return [new Date(now.getFullYear(), now.getMonth(), 1).getTime(), anchor];
    case 'prevMonth':
      return [new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), new Date(now.getFullYear(), now.getMonth(), 1).getTime()];
    case 'custom': {
      const f = new Date(`${customFrom}T00:00:00`).getTime();
      const t = new Date(`${customTo}T00:00:00`).getTime() + 86400_000; // sampai akhir hari terpilih
      return [f, Math.min(t, anchor)];
    }
  }
}

const when = (ts: number, withTime = true) =>
  new Date(ts).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) });

function fmtVal(v: number | null, unit: Unit) {
  if (v == null) return '—';
  switch (unit) {
    case '%':
      return `${fmtNum(v)}%`;
    case 'ms':
      return `${fmtNum(v)} ms`;
    case '°C':
      return `${fmtNum(v)}°C`;
    case 'B/s':
      return `${fmtBytes(v)}/dtk`;
    default:
      return fmtNum(v);
  }
}

const load = <T,>(k: string, fallback: T): T => {
  try {
    return (localStorage.getItem(k) as T) || fallback;
  } catch {
    return fallback;
  }
};
const save = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* abaikan */
  }
};

// ── Ikon garis (gaya seragam 1.75px, bukan emoji) ──
const Icon = ({ d, className = 'size-4' }: { d: ReactNode; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`} aria-hidden="true">
    {d}
  </svg>
);
const I = {
  printer: <><path d="M6 9V3h12v6" /><rect x="6" y="14" width="12" height="7" rx="1" /><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /></>,
  download: <><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></>,
  refresh: <><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 4v5h-5" /></>,
  check: <path d="m5 12 5 5 9-10" />,
  alert: <><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4" /><path d="M12 17h.01" /></>,
  octagon: <><path d="M7.9 2h8.2L22 7.9v8.2L16.1 22H7.9L2 16.1V7.9Z" /><path d="M12 8v4" /><path d="M12 16h.01" /></>,
  calendar: <><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>,
  ok: <><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>,
};

const focus = 'outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-1';
const btn2 = `inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-slate-700 ring-1 ring-slate-200 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 ${focus}`;
const field = `h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-800 transition-colors focus:border-sky-500 ${focus}`;
const labelCls = 'text-xs font-medium text-slate-500';

/** Tab Laporan: ringkasan periode per sumber, cetak/PDF, dan unduh CSV untuk Excel. */
export function ReportView({ conns }: { conns: Connection[] }) {
  const [preset, setPreset] = useState<Preset>(() => load('dbmon.report.preset', 'month'));
  const [cFrom, setCFrom] = useState(() => isoDate(new Date(Date.now() - 7 * 86400_000)));
  const [cTo, setCTo] = useState(() => isoDate(new Date()));
  const [picked, setPicked] = useState<Set<string> | null>(null); // null = semua
  const [res, setRes] = useState<'hour' | 'day' | 'minute'>('hour');
  const [fmt, setFmt] = useState<'id' | 'en'>(() => load('dbmon.report.fmt', 'id'));
  const [anchor, setAnchor] = useState(() => Date.now());
  const [data, setData] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // Kunci daftar sumber berupa teks → tidak berubah walau objek koneksi diperbarui tiap detik
  const allIds = conns.map((c) => c.id).join(',');
  const idsKey = useMemo(() => allIds.split(',').filter((id) => id && (!picked || picked.has(id))).join(','), [allIds, picked]);
  const count = idsKey ? idsKey.split(',').length : 0;
  const [from, to] = useMemo(() => periodOf(preset, cFrom, cTo, anchor), [preset, cFrom, cTo, anchor]);
  const valid = from < to && count > 0;
  const qs = `ids=${idsKey}&from=${Math.round(from)}&to=${Math.round(to)}`;
  const tooLongForMinute = to - from > 7 * 86400_000;

  const reqId = useRef(0);
  const fetchReport = useCallback(async (query: string) => {
    const my = ++reqId.current;
    setBusy(true);
    setErr('');
    try {
      const r = await apiFetch(`/api/report/summary?${query}`);
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? 'Gagal memuat laporan');
      if (my === reqId.current) setData(body);
    } catch (e) {
      if (my === reqId.current) setErr((e as Error).message);
    } finally {
      if (my === reqId.current) setBusy(false);
    }
  }, []);

  // Muat hanya saat periode / sumber benar-benar berubah (bukan setiap render)
  useEffect(() => {
    if (!valid) return;
    const t = setTimeout(() => void fetchReport(qs), 200);
    return () => clearTimeout(t);
  }, [qs, valid, fetchReport]);

  // Cetak selalu dengan tema terang (hemat tinta & terbaca di kertas)
  useEffect(() => {
    const root = document.documentElement;
    let wasDark = false;
    const before = () => {
      wasDark = root.classList.contains('dark');
      root.classList.remove('dark');
    };
    const after = () => wasDark && root.classList.add('dark');
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, []);

  const choosePreset = (p: Preset) => {
    setPreset(p);
    setAnchor(Date.now());
    save('dbmon.report.preset', p);
  };
  // "Perbarui": geser batas akhir ke saat ini; bila periodenya tetap sama (mis. Kemarin), muat ulang langsung
  const refresh = () => {
    const n = Date.now();
    const [f2, t2] = periodOf(preset, cFrom, cTo, n);
    setAnchor(n);
    if (valid && Math.round(f2) === Math.round(from) && Math.round(t2) === Math.round(to)) void fetchReport(qs);
  };

  const download = () => {
    const a = document.createElement('a');
    a.href = `/api/report/csv?${qs}&res=${res === 'minute' && tooLongForMinute ? 'hour' : res}&fmt=${fmt}`;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const toggle = (id: string) =>
    setPicked((p) => {
      const s = new Set(p ?? conns.map((c) => c.id));
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s.size === conns.length ? null : s;
    });

  return (
    <div className="report mx-auto grid max-w-[1200px] grid-cols-[minmax(0,1fr)] gap-4">
      {/* ── Kontrol (tidak ikut tercetak) ── */}
      <section aria-label="Pengaturan laporan" className="no-print grid gap-4 rounded-2xl bg-white p-4 ring-1 ring-slate-200/70 sm:p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-1.5">
            <span className={labelCls} id="period-label">
              Periode
            </span>
            <div role="radiogroup" aria-labelledby="period-label" className="flex flex-wrap gap-1 rounded-xl bg-slate-50 p-1 ring-1 ring-slate-200/70">
              {PRESETS.map((p) => {
                const on = preset === p.key;
                return (
                  <button
                    key={p.key}
                    role="radio"
                    aria-checked={on}
                    onClick={() => choosePreset(p.key)}
                    className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-sm transition-colors ${focus} ${
                      on ? 'bg-white font-semibold text-slate-900 shadow-sm ring-1 ring-slate-200' : 'font-medium text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {p.key === 'custom' && <Icon d={I.calendar} className="size-3.5" />}
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={refresh} disabled={!valid || busy} className={btn2} title="Ambil ulang data sampai saat ini">
              <Icon d={I.refresh} className={`size-4 ${busy ? 'animate-spin motion-reduce:animate-none' : ''}`} />
              Perbarui
            </button>
            <button onClick={() => window.print()} disabled={!data} className={btn2}>
              <Icon d={I.printer} />
              Cetak / PDF
            </button>
          </div>
        </div>

        {preset === 'custom' && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1.5">
              <span className={labelCls}>Dari tanggal</span>
              <input type="date" className={field} value={cFrom} max={cTo} onChange={(e) => setCFrom(e.target.value)} />
            </label>
            <label className="grid gap-1.5">
              <span className={labelCls}>Sampai tanggal</span>
              <input type="date" className={field} value={cTo} min={cFrom} max={isoDate(new Date())} onChange={(e) => setCTo(e.target.value)} />
            </label>
            {from >= to && <p className="pb-2 text-xs font-medium text-rose-700">Tanggal awal harus sebelum tanggal akhir.</p>}
          </div>
        )}

        <fieldset className="grid gap-2">
          <legend className="mb-2 flex w-full flex-wrap items-center gap-x-3 gap-y-1">
            <span className={labelCls}>
              Sumber <span className="tabular text-slate-400">({count} dari {conns.length})</span>
            </span>
            <span className="flex gap-1">
              <button className={`h-7 cursor-pointer rounded-md px-2 text-xs font-medium text-sky-700 hover:bg-sky-50 ${focus}`} onClick={() => setPicked(null)}>
                Pilih semua
              </button>
              <button className={`h-7 cursor-pointer rounded-md px-2 text-xs font-medium text-slate-500 hover:bg-slate-50 ${focus}`} onClick={() => setPicked(new Set())}>
                Kosongkan
              </button>
            </span>
          </legend>
          <div className="flex flex-wrap gap-1.5">
            {conns.map((c) => {
              const on = !picked || picked.has(c.id);
              return (
                <button
                  key={c.id}
                  aria-pressed={on}
                  onClick={() => toggle(c.id)}
                  className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full pr-3 pl-2.5 text-[13px] ring-1 transition-colors ${focus} ${
                    on ? 'bg-sky-50 font-medium text-sky-800 ring-sky-200' : 'text-slate-500 ring-slate-200 hover:bg-slate-50 hover:text-slate-700'
                  }`}
                >
                  <span className={`grid size-4 place-items-center rounded-full ${on ? 'bg-sky-600 text-onaccent' : 'ring-1 ring-slate-300'}`}>{on && <Icon d={I.check} className="size-3" />}</span>
                  {c.name}
                  <span className="text-xs font-normal opacity-70">{ENGINE_META[c.engine].label}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className="flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4">
          <div className="mr-auto grid gap-0.5">
            <span className="text-sm font-semibold text-slate-800">Unduh data mentah</span>
            <span className="text-xs text-slate-500">CSV untuk Excel · riwayat per menit 31 hari, per jam ±13 bulan</span>
          </div>
          <label className="grid gap-1.5">
            <span className={labelCls}>Resolusi</span>
            <select className={field} value={res} onChange={(e) => setRes(e.target.value as typeof res)}>
              <option value="hour">Per jam</option>
              <option value="day">Per hari</option>
              <option value="minute" disabled={tooLongForMinute}>
                Per menit{tooLongForMinute ? ' (maks. 7 hari)' : ''}
              </option>
            </select>
          </label>
          <label className="grid gap-1.5">
            <span className={labelCls}>Format angka</span>
            <select className={field} value={fmt} onChange={(e) => (setFmt(e.target.value as 'id' | 'en'), save('dbmon.report.fmt', e.target.value))}>
              <option value="id">Excel Indonesia (1,5 ;)</option>
              <option value="en">Excel English (1.5 ,)</option>
            </select>
          </label>
          <button
            onClick={download}
            disabled={!valid}
            className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-sky-600 px-4 text-sm font-semibold text-onaccent shadow-sm transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50 ${focus}`}
          >
            <Icon d={I.download} />
            Unduh CSV
          </button>
        </div>
      </section>

      {/* ── Status ── */}
      {err && (
        <div role="alert" className="no-print flex flex-wrap items-center gap-3 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-800 ring-1 ring-rose-200">
          <Icon d={I.alert} />
          <span className="flex-1">{err}</span>
          <button onClick={() => void fetchReport(qs)} className={`h-8 cursor-pointer rounded-lg px-3 font-medium ring-1 ring-rose-200 hover:bg-white/50 ${focus}`}>
            Coba lagi
          </button>
        </div>
      )}
      {!count && <EmptyState text="Pilih minimal satu sumber untuk membuat laporan." />}

      {/* ── Laporan (ini yang tercetak) ── */}
      {count > 0 && !data && !err && <ReportSkeleton />}
      {count > 0 && data && (
        <article className="relative grid grid-cols-[minmax(0,1fr)] gap-4" aria-busy={busy}>
          {/* Indikator memuat tipis: data lama tetap tampil, tidak berkedip */}
          <div className="no-print pointer-events-none absolute inset-x-4 -top-2 h-0.5 overflow-hidden rounded-full" aria-hidden="true">
            <div className={`h-full w-1/3 rounded-full bg-sky-500 transition-opacity duration-300 ${busy ? 'report-progress opacity-100' : 'opacity-0'}`} />
          </div>
          <span className="sr-only" aria-live="polite">
            {busy ? 'Memperbarui laporan' : ''}
          </span>

          <header className="report-card rounded-2xl bg-white px-5 py-5 ring-1 ring-slate-200/70">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
              <div>
                <h2 className="text-xl font-semibold tracking-tight text-slate-900">Laporan Monitoring</h2>
                <p className="mt-0.5 text-sm text-slate-600">
                  {PRESET_TITLE[preset]} · <span className="tabular">{when(data.from)}</span> – <span className="tabular">{when(data.to)}</span>
                </p>
              </div>
              <p className="text-xs text-slate-500">
                Dibuat <span className="tabular">{when(data.generatedAt)}</span>
                <span className="hidden print:inline"> · Dashboard Monitoring System</span>
              </p>
            </div>
            <Totals sources={data.sources} />
            <SummaryTable sources={data.sources} />
          </header>

          {data.sources.map((s) => (
            <SourceCard key={s.id} s={s} />
          ))}
        </article>
      )}
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return <p className="no-print rounded-2xl bg-white px-5 py-10 text-center text-sm text-slate-500 ring-1 ring-slate-200/70">{text}</p>;
}

function ReportSkeleton() {
  const bar = 'rounded-md bg-slate-100 motion-safe:animate-pulse';
  return (
    <div className="grid gap-4" aria-busy="true" aria-label="Memuat laporan">
      <div className="grid gap-3 rounded-2xl bg-white px-5 py-5 ring-1 ring-slate-200/70">
        <div className={`h-6 w-56 ${bar}`} />
        <div className={`h-4 w-80 max-w-full ${bar}`} />
        <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className={`h-16 ${bar}`} />
          ))}
        </div>
        <div className={`h-24 ${bar}`} />
      </div>
      {[0, 1].map((i) => (
        <div key={i} className={`h-44 rounded-2xl bg-white ring-1 ring-slate-200/70`}>
          <div className={`m-5 h-5 w-48 ${bar}`} />
        </div>
      ))}
    </div>
  );
}

/** Angka besar ringkasan seluruh sumber */
function Totals({ sources }: { sources: SourceReport[] }) {
  const crit = sources.reduce((a, s) => a + s.alerts.critical, 0);
  const warn = sources.reduce((a, s) => a + s.alerts.warning, 0);
  const down = sources.reduce((a, s) => a + s.alerts.downtimeMs, 0);
  const affected = sources.filter((s) => s.alerts.downtimeMs > 0).length;
  const cov = sources.length ? sources.reduce((a, s) => a + s.coveragePct, 0) / sources.length : 0;
  const items: { label: string; value: string; note: string; tone?: string }[] = [
    { label: 'Sumber dilaporkan', value: String(sources.length), note: `data terpantau rata-rata ${fmtNum(cov)}%` },
    { label: 'Alert kritis', value: String(crit), note: crit ? 'perlu ditinjau' : 'tidak ada', tone: crit ? STATUS.critical : undefined },
    { label: 'Alert waspada', value: String(warn), note: warn ? 'di periode ini' : 'tidak ada', tone: warn ? STATUS.warning : undefined },
    { label: 'Total terputus', value: down ? fmtDur(down) : '0', note: down ? `pada ${affected} sumber` : 'semua tersambung', tone: down ? STATUS.critical : STATUS.good },
  ];
  return (
    <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-slate-200/70 ring-1 ring-slate-200/70 sm:grid-cols-4">
      {items.map((x) => (
        <div key={x.label} className="bg-white px-4 py-3">
          <dt className="text-xs font-medium text-slate-500">{x.label}</dt>
          <dd className="tabular mt-0.5 text-2xl leading-8 font-semibold text-slate-900" style={{ color: x.tone }}>
            {x.value}
          </dd>
          <dd className="text-xs text-slate-500">{x.note}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Tabel ringkas semua sumber di bagian atas laporan */
function SummaryTable({ sources }: { sources: SourceReport[] }) {
  const th = 'px-3 py-2 text-xs font-medium text-slate-500';
  return (
    <div className="mt-4 overflow-x-auto rounded-xl ring-1 ring-slate-200/70">
      <table className="w-full min-w-[640px] text-sm">
        <caption className="sr-only">Ringkasan per sumber</caption>
        <thead className="bg-slate-50 text-left">
          <tr>
            <th scope="col" className={th}>
              Sumber
            </th>
            <th scope="col" className={`${th} text-right`}>
              Data terpantau
            </th>
            <th scope="col" className={`${th} text-right`}>
              Terputus
            </th>
            <th scope="col" className={`${th} text-right`}>
              Kritis
            </th>
            <th scope="col" className={`${th} text-right`}>
              Waspada
            </th>
            <th scope="col" className={`${th} text-right`}>
              SLA
            </th>
          </tr>
        </thead>
        <tbody>
          {sources.map((s) => {
            const below = s.sla?.uptimePct != null && s.sla.uptimePct < (s.slaTarget ?? 99.5);
            return (
              <tr key={s.id} className="border-t border-slate-100">
                <th scope="row" className="px-3 py-2 text-left font-normal">
                  <span className="block font-medium text-slate-800">{s.name}</span>
                  <span className="block text-xs text-slate-500">{s.engineLabel}</span>
                </th>
                <td className="tabular px-3 py-2 text-right text-slate-700">{fmtNum(s.coveragePct)}%</td>
                <td className="tabular px-3 py-2 text-right" style={{ color: s.alerts.downtimeMs ? STATUS.critical : undefined }}>
                  {s.alerts.downtimeMs ? fmtDur(s.alerts.downtimeMs) : <span className="text-slate-400">—</span>}
                </td>
                <td className="tabular px-3 py-2 text-right" style={{ color: s.alerts.critical ? STATUS.critical : undefined }}>
                  {s.alerts.critical || <span className="text-slate-400">0</span>}
                </td>
                <td className="tabular px-3 py-2 text-right" style={{ color: s.alerts.warning ? STATUS.warning : undefined }}>
                  {s.alerts.warning || <span className="text-slate-400">0</span>}
                </td>
                <td className="tabular px-3 py-2 text-right font-semibold">
                  {s.sla?.uptimePct == null ? (
                    <span className="font-normal text-slate-400">—</span>
                  ) : (
                    <span className="inline-flex items-center gap-1" style={{ color: below ? STATUS.critical : STATUS.good }}>
                      <Icon d={below ? I.alert : I.ok} className="size-3.5" />
                      {s.sla.uptimePct.toFixed(3)}%<span className="sr-only">{below ? ' (di bawah target)' : ' (memenuhi target)'}</span>
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SourceCard({ s }: { s: SourceReport }) {
  const [all, setAll] = useState(false);
  const alerts = all ? s.alerts.list : s.alerts.list.slice(0, 8);
  const sla = s.sla;
  const target = s.slaTarget ?? 99.5;
  const h4 = 'mb-2 text-sm font-semibold text-slate-800';
  return (
    <section className="report-card rounded-2xl bg-white px-5 py-5 ring-1 ring-slate-200/70" aria-labelledby={`rep-${s.id}`}>
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-slate-100 pb-3">
        <h3 id={`rep-${s.id}`} className="text-base font-semibold text-slate-900">
          {s.name}
        </h3>
        <span className="text-sm text-slate-500">
          {s.engineLabel} · {s.host}
        </span>
        <span className="ml-auto text-xs text-slate-500">
          Data terpantau <span className="tabular font-medium text-slate-700">{fmtNum(s.coveragePct)}%</span> dari periode
        </span>
      </header>

      <div className="mt-4 grid gap-6 md:grid-cols-2 print:grid-cols-2">
        <div className="min-w-0">
          {sla && (
            <dl className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label={`Uptime (target ${target}%)`} value={sla.uptimePct == null ? '—' : `${sla.uptimePct.toFixed(3)}%`} tone={sla.uptimePct == null ? undefined : sla.uptimePct < target ? STATUS.critical : STATUS.good} />
              <Stat label="Total downtime" value={fmtDur(sla.downtimeMs)} />
              <Stat label="Gangguan" value={String(sla.incidents)} />
              <Stat label="Packet loss" value={sla.lossPct == null ? '—' : `${fmtNum(sla.lossPct)}%`} />
              <Stat label="Latency rata-rata" value={sla.latencyAvg == null ? '—' : `${Math.round(sla.latencyAvg)} ms`} />
              <Stat label="Terpantau" value={`${fmtNum(sla.coveragePct)}%`} />
            </dl>
          )}
          {s.rows.length ? (
            <table className="w-full text-sm">
              <caption className="sr-only">Metrik {s.name}</caption>
              <thead>
                <tr className="text-left text-xs text-slate-500">
                  <th scope="col" className="pb-1.5 font-medium">
                    Metrik
                  </th>
                  <th scope="col" className="pb-1.5 text-right font-medium">
                    Rata-rata
                  </th>
                  <th scope="col" className="pb-1.5 text-right font-medium">
                    Tertinggi
                  </th>
                </tr>
              </thead>
              <tbody>
                {s.rows.map((r) => (
                  <tr key={r.label} className="border-t border-slate-100">
                    <th scope="row" className="py-1.5 text-left font-normal text-slate-700">
                      {r.label}
                    </th>
                    <td className="tabular py-1.5 text-right text-slate-700">{fmtVal(r.avg, r.unit)}</td>
                    <td className="tabular py-1.5 text-right font-semibold text-slate-900">{fmtVal(r.max, r.unit)}</td>
                  </tr>
                ))}
                {s.totals
                  .filter((t) => t.value != null)
                  .map((t) => (
                    <tr key={t.label} className="border-t border-slate-100">
                      <th scope="row" className="py-1.5 text-left font-normal text-slate-700">
                        {t.label}
                      </th>
                      <td className="tabular py-1.5 text-right font-semibold text-slate-900" colSpan={2}>
                        {Math.round(t.value!).toLocaleString('id-ID')}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          ) : (
            <p className="rounded-lg bg-slate-50 px-3 py-4 text-sm text-slate-500">Belum ada data tersimpan di periode ini.</p>
          )}
        </div>

        <div className="min-w-0">
          {s.incidents && s.incidents.length > 0 && (
            <div className="mb-5">
              <h4 className={h4}>
                Gangguan ISP <span className="tabular font-normal text-slate-500">({s.incidents.length})</span>
              </h4>
              <ul className="divide-y divide-slate-100 text-sm">
                {s.incidents.slice(0, 10).map((i) => (
                  <li key={i.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-3 py-1.5">
                    <span className="tabular text-xs text-slate-500">{when(i.start)}</span>
                    <span className="truncate text-slate-700" title={i.reason ?? ''}>
                      {i.reason ?? '—'}
                    </span>
                    <span className="tabular font-semibold" style={{ color: STATUS.critical }}>
                      {i.ongoing ? 'berlangsung' : fmtDur(i.durationMs)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <h4 className={h4}>
            Riwayat alert{' '}
            <span className="font-normal text-slate-500">
              (<span className="tabular">{s.alerts.critical}</span> kritis · <span className="tabular">{s.alerts.warning}</span> waspada)
            </span>
          </h4>
          {!s.alerts.list.length ? (
            <p className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-3 text-sm text-slate-600">
              <span style={{ color: STATUS.good }}>
                <Icon d={I.ok} className="size-4" />
              </span>
              Tidak ada alert di periode ini
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {alerts.map((a) => {
                const crit = a.severity === 'critical';
                return (
                  <li key={a.id} className="grid grid-cols-[1rem_minmax(0,1fr)_auto] gap-2.5 py-2" title={a.message ?? ''}>
                    <span className="pt-0.5" style={{ color: crit ? STATUS.critical : STATUS.warning }}>
                      <Icon d={crit ? I.octagon : I.alert} />
                      <span className="sr-only">{crit ? 'Kritis' : 'Waspada'}</span>
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-slate-800">{a.title}</span>
                      <span className="tabular block text-xs text-slate-500">
                        {when(a.start)}
                        {a.end ? ` – ${when(a.end)}` : ' · masih aktif'}
                      </span>
                    </span>
                    <span className="tabular text-slate-600">{fmtDur(a.durationMs)}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {s.alerts.list.length > 8 && (
            <button className={`no-print mt-2 h-8 cursor-pointer rounded-md px-2 text-sm font-medium text-sky-700 hover:bg-sky-50 ${focus}`} onClick={() => setAll((x) => !x)} aria-expanded={all}>
              {all ? 'Ringkas' : `Tampilkan semua (${s.alerts.list.length})`}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200/60">
      <dt className="truncate text-xs text-slate-500" title={label}>
        {label}
      </dt>
      <dd className="tabular text-base font-semibold text-slate-900" style={{ color: tone }}>
        {value}
      </dd>
    </div>
  );
}
