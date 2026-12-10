import React, { useState, useEffect, useMemo } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  Link2,
  Loader2,
  Plus,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { supabase } from '@/lib/supabase';
import { Item } from '@/types';
import { getChecklistForCategory, OfficialChecklistLink } from '@/lib/lostChecklist';
import { apiFetchJson } from '@/lib/api';

interface LostChecklistCardProps {
  item: Item;
  justSubmitted?: boolean;
}

export const LostChecklistCard: React.FC<LostChecklistCardProps> = ({
  item,
  justSubmitted = false,
}) => {
  const { t } = useTranslation(['item', 'common']);

  const definition = useMemo(
    () => getChecklistForCategory(item.category?.slug || item.category?.name),
    [item.category?.slug, item.category?.name]
  );

  const [checkedSteps, setCheckedSteps] = useState<string[]>([]);
  const [officialLinks, setOfficialLinks] = useState<OfficialChecklistLink[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saved' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [showAddLink, setShowAddLink] = useState(false);
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const loadChecklist = async () => {
      setIsLoading(true);
      setErrorMsg(null);
      try {
        const session = (await supabase?.auth.getSession())?.data.session;
        if (!session?.access_token) {
          setIsLoading(false);
          return;
        }
        const res = await apiFetchJson<{
          checked_steps?: string[];
          official_links?: OfficialChecklistLink[];
        }>(`/api/items/${item.id}/checklist`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (!cancelled && res.ok && res.data) {
          setCheckedSteps(Array.isArray(res.data.checked_steps) ? res.data.checked_steps : []);
          setOfficialLinks(Array.isArray(res.data.official_links) ? res.data.official_links : []);
        } else if (!cancelled && res.error) {
          setErrorMsg(res.error);
        }
      } catch {
        if (!cancelled) {
          setErrorMsg(t('item:next_steps.load_error', 'Could not load checklist progress.'));
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    loadChecklist();
    return () => {
      cancelled = true;
    };
  }, [item.id, t]);

  const persistChecklist = async (nextChecked: string[], nextLinks: OfficialChecklistLink[]) => {
    setIsSaving(true);
    setSaveStatus('idle');
    setErrorMsg(null);
    try {
      const session = (await supabase?.auth.getSession())?.data.session;
      const res = await apiFetchJson<any>(`/api/items/${item.id}/checklist`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({
          category_group: definition.group,
          checked_steps: nextChecked,
          official_links: nextLinks,
        }),
      });
      if (!res.ok) {
        throw new Error(res.error || 'Save failed');
      }
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 2500);
    } catch (err: any) {
      setSaveStatus('error');
      setErrorMsg(err?.message || t('item:next_steps.save_error', 'Could not save progress.'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleStep = (stepId: string) => {
    const exists = checkedSteps.includes(stepId);
    const next = exists ? checkedSteps.filter((s) => s !== stepId) : [...checkedSteps, stepId];
    setCheckedSteps(next);
    persistChecklist(next, officialLinks);
  };

  const handleAddOfficialLink = (e: React.FormEvent) => {
    e.preventDefault();
    setLinkError(null);
    const cleanLabel = linkLabel.trim();
    const cleanUrl = linkUrl.trim();
    if (!cleanLabel) {
      setLinkError(t('item:next_steps.link_label_required', 'Please enter a website name.'));
      return;
    }
    try {
      const parsed = new URL(cleanUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        setLinkError(t('item:next_steps.link_url_invalid', 'Enter a valid http:// or https:// website URL.'));
        return;
      }
    } catch {
      setLinkError(t('item:next_steps.link_url_invalid', 'Enter a valid http:// or https:// website URL.'));
      return;
    }

    const nextLinks = [...officialLinks, { label: cleanLabel, url: cleanUrl }];
    setOfficialLinks(nextLinks);
    setLinkLabel('');
    setLinkUrl('');
    setShowAddLink(false);
    persistChecklist(checkedSteps, nextLinks);
  };

  const handleRemoveLink = (idx: number) => {
    const nextLinks = officialLinks.filter((_, i) => i !== idx);
    setOfficialLinks(nextLinks);
    persistChecklist(checkedSteps, nextLinks);
  };

  const completedCount = definition.stepIds.filter((s) => checkedSteps.includes(s)).length;
  const totalCount = definition.stepIds.length;
  const progressPct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return (
    <section
      aria-labelledby="lost-checklist-heading"
      className={`p-5 sm:p-6 rounded-2xl border shadow-sm space-y-4 transition-colors ${
        justSubmitted
          ? 'bg-gradient-to-br from-teal-50 via-white to-blue-50 dark:from-teal-950/30 dark:via-slate-800 dark:to-blue-950/30 border-teal-300 dark:border-teal-800'
          : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="p-2 rounded-xl bg-teal-100 dark:bg-teal-900/60 text-teal-700 dark:text-teal-300">
              <ClipboardCheck className="w-5 h-5" />
            </span>
            <div>
              <h3
                id="lost-checklist-heading"
                className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white"
              >
                {t('item:next_steps.title', 'What to do next')}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {justSubmitted
                  ? t('item:next_steps.just_submitted_subtitle', 'Your lost report is live. Take these recommended practical steps right away:')
                  : t('item:next_steps.subtitle', 'Track your recovery steps privately. Only you can view or update this checklist.')}
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs font-bold">
          {isSaving && (
            <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              {t('common:actions.saving', 'Saving...')}
            </span>
          )}
          {saveStatus === 'saved' && (
            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {t('item:next_steps.saved', 'Saved')}
            </span>
          )}
          <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
            {t('item:next_steps.progress', '{{done}}/{{total}} done', {
              done: completedCount,
              total: totalCount,
            })}
          </span>
        </div>
      </div>

      {/* Progress Bar */}
      <div
        className="w-full h-2 bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden"
        role="progressbar"
        aria-valuenow={progressPct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={t('item:next_steps.title', 'What to do next')}
      >
        <div
          className="h-full bg-gradient-to-r from-teal-500 to-blue-600 transition-all duration-300"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2"
        >
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {isLoading ? (
        <div className="py-4 flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>{t('common:actions.loading', 'Loading...')}</span>
        </div>
      ) : (
        <ul className="space-y-2">
          {definition.stepIds.map((stepId) => {
            const isChecked = checkedSteps.includes(stepId);
            const title = t(`item:next_steps.groups.${definition.group}.steps.${stepId}.title`);
            const detail = t(`item:next_steps.groups.${definition.group}.steps.${stepId}.detail`);

            return (
              <li key={stepId}>
                <label
                  className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition ${
                    isChecked
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-900/60'
                      : 'bg-slate-50/80 dark:bg-slate-900/50 border-slate-200/80 dark:border-slate-700/80 hover:border-teal-400 dark:hover:border-teal-700'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => handleToggleStep(stepId)}
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500 shrink-0"
                    aria-label={title}
                  />
                  <div className="min-w-0 flex-1">
                    <span
                      className={`block text-xs sm:text-sm font-bold ${
                        isChecked
                          ? 'line-through text-slate-500 dark:text-slate-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {title}
                    </span>
                    <span className="block text-xs text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
                      {detail}
                    </span>
                  </div>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      {/* User-added official reference websites */}
      <div className="pt-3 border-t border-slate-200/70 dark:border-slate-700/70 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-blue-500" />
              {t('item:next_steps.official_links_title', 'Your Official Reference Websites (Optional)')}
            </h4>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {t('item:next_steps.official_links_hint', 'Bookmark only official websites you add yourself (never enter card numbers, passwords, or private account details).')}
            </p>
          </div>
          {officialLinks.length < 5 && !showAddLink && (
            <button
              type="button"
              onClick={() => setShowAddLink(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 hover:bg-blue-100 transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {t('item:next_steps.add_link_btn', 'Add Website')}
            </button>
          )}
        </div>

        {officialLinks.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {officialLinks.map((lnk, idx) => (
              <div
                key={`${lnk.url}-${idx}`}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs"
              >
                <a
                  href={lnk.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-blue-600 dark:text-blue-400 hover:underline break-all"
                >
                  <span>{lnk.label}</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
                <button
                  type="button"
                  onClick={() => handleRemoveLink(idx)}
                  aria-label={t('common:actions.delete', 'Delete')}
                  className="text-slate-400 hover:text-rose-600 transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {showAddLink && (
          <form onSubmit={handleAddOfficialLink} className="grid grid-cols-1 sm:grid-cols-5 gap-2 pt-1">
            <input
              type="text"
              value={linkLabel}
              onChange={(e) => setLinkLabel(e.target.value)}
              placeholder={t('item:next_steps.link_label_placeholder', 'e.g. Find My Device portal')}
              maxLength={80}
              className="sm:col-span-2 px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
            />
            <input
              type="url"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              placeholder="https://..."
              className="sm:col-span-2 px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
            />
            <div className="flex items-center gap-1.5">
              <button
                type="submit"
                className="flex-1 px-3 py-2 text-xs font-bold rounded-xl bg-blue-600 hover:bg-blue-700 text-white transition cursor-pointer"
              >
                {t('common:actions.save', 'Save')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddLink(false);
                  setLinkError(null);
                }}
                className="px-2.5 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                {t('common:actions.cancel', 'Cancel')}
              </button>
            </div>
            {linkError && (
              <p className="sm:col-span-5 text-xs text-rose-600 dark:text-rose-400">{linkError}</p>
            )}
          </form>
        )}

        <p className="text-[11px] text-slate-500 dark:text-slate-400 italic">
          {t('item:next_steps.disclaimer', 'These steps are general practical reminders and not legal, financial, or medical advice.')}
        </p>
      </div>
    </section>
  );
};
