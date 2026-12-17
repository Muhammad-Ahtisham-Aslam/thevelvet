import React from 'react';
import {
  Crown,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  KeyRound,
  LayoutGrid,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';

interface PortalLink {
  title: string;
  subtitle: string;
  href: string;
  icon: React.ReactNode;
}

const PORTAL_LINKS: PortalLink[] = [
  {
    title: 'Official Website',
    subtitle: 'Public landing showcase & application entry',
    href: '/velvet/index.html',
    icon: <Crown className="h-5 w-5 text-amber-300" />,
  },
  {
    title: 'Secure Gateway',
    subtitle: 'Role-verified login & portal directory',
    href: '/velvet/gateway.html',
    icon: <KeyRound className="h-5 w-5 text-amber-300" />,
  },
  {
    title: 'Management Console',
    subtitle: 'Neon Vault, approvals inbox, ratings & salaries',
    href: '/velvet/portal.html',
    icon: <ShieldCheck className="h-5 w-5 text-amber-300" />,
  },
  {
    title: 'Candidate Application',
    subtitle: 'Public membership registration form',
    href: '/velvet/apply.html',
    icon: <UserPlus className="h-5 w-5 text-amber-300" />,
  },
  {
    title: 'Velvet BMS',
    subtitle: 'Member dossier & Member ID history tracker',
    href: '/velvet/bms.html',
    icon: <Users className="h-5 w-5 text-amber-300" />,
  },
  {
    title: 'Hall of Queens',
    subtitle: 'Leadership archives & eras showcase',
    href: '/velvet/queens.html',
    icon: <Crown className="h-5 w-5 text-amber-300" />,
  },
  {
    title: 'Unified Executive Portal',
    subtitle: 'Tabbed multi-module workspace',
    href: '/velvet/unified.html',
    icon: <LayoutGrid className="h-5 w-5 text-amber-300" />,
  },
  {
    title: 'All-in-One Master File',
    subtitle: 'Single-file packaged executive suite',
    href: '/velvet/master/THE_VELVET_MASTER.html',
    icon: <FileCode2 className="h-5 w-5 text-amber-300" />,
  },
];

const RESOURCES = [
  {
    label: 'supabase-setup.sql',
    description: 'Relational tables, RLS, Realtime publication & row-locked RPCs',
    href: '/velvet/supabase-setup.sql',
  },
  {
    label: 'supabase-migration-v2.sql',
    description: 'Non-destructive KV-to-relational migration (preserves V-88 & V-95)',
    href: '/velvet/supabase-migration-v2.sql',
  },
  {
    label: 'DEPLOYMENT_AND_SETUP.md',
    description: 'Step-by-step Supabase SQL & hosting setup instructions',
    href: '/velvet/DEPLOYMENT_AND_SETUP.md',
  },
  {
    label: 'MIGRATION_AND_VERIFICATION.md',
    description: 'Zero-data-loss verification & backup instructions',
    href: '/velvet/MIGRATION_AND_VERIFICATION.md',
  },
  {
    label: 'BUGFIX_SUMMARY.md',
    description: 'Architecture notes covering all sync, logo & concurrency fixes',
    href: '/velvet/BUGFIX_SUMMARY.md',
  },
];

export default function App() {
  return (
    <div className="min-h-screen bg-[#07070c] text-[#f5efe6] selection:bg-amber-400/20 selection:text-amber-200">
      <div className="mx-auto max-w-5xl px-6 py-12">
        <header className="flex flex-col gap-6 border-b border-amber-500/20 pb-8 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <div className="h-16 w-16 shrink-0 overflow-hidden rounded-2xl border border-amber-400/50 bg-[#12060c] shadow-lg shadow-amber-500/10">
              <img
                src="/velvet/images/velvet-logo-default.svg"
                alt="THE VELVET Official Logo"
                className="h-full w-full object-cover"
              />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.28em] text-amber-300/80">
                Repaired Package Ready
              </p>
              <h1 className="mt-1 text-3xl font-bold tracking-wider text-amber-100">
                THE VELVET
              </h1>
              <p className="mt-1 text-sm text-stone-400">
                Original UI & branding preserved with Supabase Realtime sync, priority logo cache & row-locked approvals.
              </p>
            </div>
          </div>

          <a
            href="/THE_VELVET_FIXED.zip"
            download="THE_VELVET_FIXED.zip"
            className="inline-flex shrink-0 items-center justify-center gap-2.5 rounded-xl bg-gradient-to-r from-amber-300 via-amber-400 to-yellow-500 px-5 py-3 text-sm font-bold text-[#140a05] shadow-lg shadow-amber-500/20 transition hover:brightness-105"
          >
            <Download className="h-4 w-4" />
            <span>Download THE_VELVET_FIXED.zip</span>
          </a>
        </header>

        <section className="mt-10">
          <h2 className="text-xs font-semibold uppercase tracking-[0.24em] text-amber-300/80">
            Open Repaired Portals
          </h2>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {PORTAL_LINKS.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="group flex flex-col justify-between rounded-2xl border border-amber-500/20 bg-[#100d18] p-4 transition hover:border-amber-400/50 hover:bg-[#171223]"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-400/25 bg-amber-400/10">
                      {item.icon}
                    </span>
                    <ExternalLink className="h-4 w-4 text-stone-500 transition group-hover:text-amber-300" />
                  </div>
                  <h3 className="mt-4 text-sm font-semibold text-amber-100">
                    {item.title}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-stone-400">
                    {item.subtitle}
                  </p>
                </div>
              </a>
            ))}
          </div>
        </section>

        <section className="mt-10 rounded-2xl border border-amber-500/25 bg-[#0f0c16] p-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-amber-100">
                Supabase Provisioning & Documentation
              </h2>
              <p className="mt-1 text-xs text-stone-400">
                Execute <span className="font-mono text-amber-200">supabase-setup.sql</span> then{' '}
                <span className="font-mono text-amber-200">supabase-migration-v2.sql</span> in your Supabase SQL Editor to activate row-locked approvals and relational Realtime deltas without losing existing data.
              </p>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
            {RESOURCES.map((res) => (
              <a
                key={res.href}
                href={res.href}
                download={res.label}
                className="flex items-start gap-3 rounded-xl border border-stone-800 bg-[#09080f] p-3.5 transition hover:border-amber-400/40"
              >
                <FileText className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-xs font-semibold text-amber-200">
                    {res.label}
                  </p>
                  <p className="mt-0.5 text-xs text-stone-400">
                    {res.description}
                  </p>
                </div>
                <Download className="mt-0.5 h-4 w-4 shrink-0 text-stone-500" />
              </a>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
