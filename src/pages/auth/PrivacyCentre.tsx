import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import * as z from 'zod';
import {
  Shield,
  Download,
  Trash2,
  Laptop,
  LogOut,
  Eye,
  Bell,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  ArrowLeft,
  Lock,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import { apiUrl, parseJsonSafely } from '@/lib/api';
import { formatDate } from '@/lib/utils';

interface SessionRow {
  id: string;
  device_label: string;
  last_active_at: string;
  created_at?: string;
  is_current?: boolean;
}

const deleteConfirmSchema = z.object({
  confirmation: z.literal('DELETE MY ACCOUNT'),
});

export const PrivacyCentrePage: React.FC = () => {
  const { t } = useTranslation(['auth', 'common']);
  const { profile, refreshProfile, signOut } = useAuth();
  const navigate = useNavigate();

  // Preferences state
  const [profileVisibility, setProfileVisibility] = useState<'community' | 'private'>(
    (profile as any)?.profile_visibility === 'private' ? 'private' : 'community'
  );
  const [leaderboardOptIn, setLeaderboardOptIn] = useState<boolean>(profile?.leaderboard_opt_in ?? true);
  const [weeklyDigest, setWeeklyDigest] = useState<boolean>(profile?.weekly_digest_enabled ?? true);
  const [notifyMatches, setNotifyMatches] = useState<boolean>(true);
  const [notifyMessages, setNotifyMessages] = useState<boolean>(true);
  const [notifyClaims, setNotifyClaims] = useState<boolean>(true);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefsMsg, setPrefsMsg] = useState<string | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);

  // Sessions state
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [signingOutOthers, setSigningOutOthers] = useState(false);
  const [sessionsMsg, setSessionsMsg] = useState<string | null>(null);

  // Data export state
  const [isExporting, setIsExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  // Account deletion state
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteText, setDeleteText] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const getToken = async (): Promise<string | null> => {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token || null;
  };

  useEffect(() => {
    setProfileVisibility((profile as any)?.profile_visibility === 'private' ? 'private' : 'community');
    setLeaderboardOptIn(profile?.leaderboard_opt_in ?? true);
    setWeeklyDigest(profile?.weekly_digest_enabled ?? true);
  }, [profile]);

  const loadSessions = async () => {
    setLoadingSessions(true);
    try {
      const token = await getToken();
      if (!token) {
        setLoadingSessions(false);
        return;
      }
      const res = await fetch(apiUrl('/api/privacy/sessions'), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const parsed = await parseJsonSafely<{ sessions: SessionRow[] }>(res);
      if (parsed.ok && parsed.data?.sessions) {
        setSessions(parsed.data.sessions);
      }
    } catch {
      // Fail gracefully
    } finally {
      setLoadingSessions(false);
    }
  };

  useEffect(() => {
    loadSessions();
    // Load existing notification preferences from Supabase if available
    (async () => {
      if (!profile?.id) return;
      try {
        const { data } = await supabase
          .from('notification_preferences')
          .select('notify_matches, notify_messages, notify_claims')
          .eq('user_id', profile.id)
          .maybeSingle();
        if (data) {
          setNotifyMatches(data.notify_matches ?? true);
          setNotifyMessages(data.notify_messages ?? true);
          setNotifyClaims(data.notify_claims ?? true);
        }
      } catch {
        // Ignore if table not migrated
      }
    })();
  }, [profile?.id]);

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPrefs(true);
    setPrefsMsg(null);
    setPrefsError(null);

    try {
      const token = await getToken();
      const res = await fetch(apiUrl('/api/privacy/preferences'), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          profile_visibility: profileVisibility,
          leaderboard_opt_in: leaderboardOptIn,
          weekly_digest_enabled: weeklyDigest,
          notify_matches: notifyMatches,
          notify_messages: notifyMessages,
          notify_claims: notifyClaims,
        }),
      });
      const parsed = await parseJsonSafely(res);
      if (!parsed.ok) {
        setPrefsError(parsed.error || t('auth:privacy_centre.error_generic'));
      } else {
        setPrefsMsg(t('auth:privacy_centre.preferences_saved'));
        await refreshProfile();
      }
    } catch {
      setPrefsError(t('auth:privacy_centre.error_generic'));
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleExportData = async () => {
    setIsExporting(true);
    setExportMsg(null);
    setExportError(null);
    try {
      const token = await getToken();
      const res = await fetch(apiUrl('/api/privacy/export'), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const parsed = await parseJsonSafely(res);
        setExportError(parsed.error || t('auth:privacy_centre.error_generic'));
        return;
      }
      const jsonData = await res.json();
      const blob = new Blob([JSON.stringify(jsonData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `findit-personal-data-${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setExportMsg(t('auth:privacy_centre.export_success'));
    } catch {
      setExportError(t('auth:privacy_centre.error_generic'));
    } finally {
      setIsExporting(false);
    }
  };

  const handleSignOutOtherDevices = async () => {
    setSigningOutOthers(true);
    setSessionsMsg(null);
    try {
      const token = await getToken();
      const res = await fetch(apiUrl('/api/privacy/sessions/sign-out-others'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const parsed = await parseJsonSafely(res);
      if (parsed.ok) {
        setSessionsMsg(t('auth:privacy_centre.sessions_revoked'));
        await loadSessions();
      }
    } finally {
      setSigningOutOthers(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeleteError(null);
    const check = deleteConfirmSchema.safeParse({ confirmation: deleteText.trim() });
    if (!check.success) {
      setDeleteError(t('auth:privacy_centre.delete_confirm_mismatch'));
      return;
    }

    setIsDeleting(true);
    try {
      const token = await getToken();
      const res = await fetch(apiUrl('/api/privacy/delete-account'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ confirmation: deleteText.trim() }),
      });
      const parsed = await parseJsonSafely<{ error?: string; code?: string }>(res);
      if (!parsed.ok) {
        if (parsed.status === 409 || parsed.data?.code === 'ACTIVE_CLAIM_OR_HANDOVER_IN_PROGRESS') {
          setDeleteError(t('auth:privacy_centre.delete_blocked_active_claim'));
        } else {
          setDeleteError(parsed.error || t('auth:privacy_centre.error_generic'));
        }
        return;
      }

      await signOut();
      navigate('/');
    } catch {
      setDeleteError(t('auth:privacy_centre.error_generic'));
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="space-y-1">
          <Link
            to="/profile"
            className="inline-flex items-center text-xs font-semibold text-teal-600 dark:text-teal-400 hover:underline mb-1"
          >
            <ArrowLeft className="w-3.5 h-3.5 mr-1" />
            {t('common:actions.back')}
          </Link>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
            <Shield className="w-7 h-7 text-teal-600 dark:text-teal-400 shrink-0" />
            <span>{t('auth:privacy_centre.title')}</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            {t('auth:privacy_centre.subtitle')}
          </p>
        </div>
      </div>

      {/* 1. Data Portability / Export JSON */}
      <section
        aria-labelledby="export-data-heading"
        className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700 p-6 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start space-x-3">
            <div className="w-10 h-10 rounded-xl bg-teal-500/10 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
              <Download className="w-5 h-5" />
            </div>
            <div>
              <h2 id="export-data-heading" className="text-base font-bold text-slate-900 dark:text-white">
                {t('auth:privacy_centre.export_title')}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {t('auth:privacy_centre.export_description')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleExportData}
            disabled={isExporting}
            className="inline-flex items-center justify-center px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold shadow-xs transition disabled:opacity-60 cursor-pointer shrink-0 focus-visible:ring-2 focus-visible:ring-teal-500"
          >
            {isExporting ? (
              <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
            ) : (
              <Download className="w-4 h-4 mr-1.5" />
            )}
            {isExporting ? t('auth:privacy_centre.exporting') : t('auth:privacy_centre.export_button')}
          </button>
        </div>

        {exportMsg && (
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{exportMsg}</span>
          </div>
        )}
        {exportError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{exportError}</span>
          </div>
        )}
      </section>

      {/* 2. Visibility & Notification Preferences */}
      <section
        aria-labelledby="visibility-prefs-heading"
        className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700 p-6 space-y-5"
      >
        <div className="flex items-start space-x-3 pb-4 border-b border-slate-100 dark:border-slate-700">
          <div className="w-10 h-10 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
            <Eye className="w-5 h-5" />
          </div>
          <div>
            <h2 id="visibility-prefs-heading" className="text-base font-bold text-slate-900 dark:text-white">
              {t('auth:privacy_centre.prefs_title')}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t('auth:privacy_centre.prefs_description')}
            </p>
          </div>
        </div>

        {prefsMsg && (
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{prefsMsg}</span>
          </div>
        )}
        {prefsError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{prefsError}</span>
          </div>
        )}

        <form onSubmit={handleSavePreferences} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 cursor-pointer">
              <input
                type="radio"
                name="profileVisibility"
                value="community"
                checked={profileVisibility === 'community'}
                onChange={() => setProfileVisibility('community')}
                className="mt-1 text-teal-600 focus:ring-teal-500"
              />
              <div>
                <span className="block text-xs font-bold text-slate-900 dark:text-white">
                  {t('auth:privacy_centre.visibility_community')}
                </span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {t('auth:privacy_centre.visibility_community_desc')}
                </span>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 cursor-pointer">
              <input
                type="radio"
                name="profileVisibility"
                value="private"
                checked={profileVisibility === 'private'}
                onChange={() => setProfileVisibility('private')}
                className="mt-1 text-teal-600 focus:ring-teal-500"
              />
              <div>
                <span className="block text-xs font-bold text-slate-900 dark:text-white">
                  {t('auth:privacy_centre.visibility_private')}
                </span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {t('auth:privacy_centre.visibility_private_desc')}
                </span>
              </div>
            </label>
          </div>

          <div className="space-y-2.5 pt-2">
            {[
              {
                id: 'priv-leaderboard',
                checked: leaderboardOptIn,
                onChange: setLeaderboardOptIn,
                label: t('auth:privacy_centre.toggle_leaderboard'),
              },
              {
                id: 'priv-digest',
                checked: weeklyDigest,
                onChange: setWeeklyDigest,
                label: t('auth:privacy_centre.toggle_digest'),
              },
              {
                id: 'priv-matches',
                checked: notifyMatches,
                onChange: setNotifyMatches,
                label: t('auth:privacy_centre.toggle_matches'),
              },
              {
                id: 'priv-messages',
                checked: notifyMessages,
                onChange: setNotifyMessages,
                label: t('auth:privacy_centre.toggle_messages'),
              },
              {
                id: 'priv-claims',
                checked: notifyClaims,
                onChange: setNotifyClaims,
                label: t('auth:privacy_centre.toggle_claims'),
              },
            ].map((item) => (
              <label
                key={item.id}
                htmlFor={item.id}
                className="flex items-center justify-between p-3 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/50 dark:bg-slate-900/30 cursor-pointer"
              >
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-2">
                  <Bell className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  {item.label}
                </span>
                <input
                  id={item.id}
                  type="checkbox"
                  checked={item.checked}
                  onChange={(e) => item.onChange(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                />
              </label>
            ))}
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={savingPrefs}
              className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 text-xs font-bold transition disabled:opacity-60 flex items-center cursor-pointer focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              {savingPrefs ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  {t('common:actions.saving')}
                </>
              ) : (
                t('common:actions.save')
              )}
            </button>
          </div>
        </form>
      </section>

      {/* 3. Active Sessions & Devices */}
      <section
        aria-labelledby="active-sessions-heading"
        className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700 p-6 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-700">
          <div className="flex items-start space-x-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <Laptop className="w-5 h-5" />
            </div>
            <div>
              <h2 id="active-sessions-heading" className="text-base font-bold text-slate-900 dark:text-white">
                {t('auth:privacy_centre.sessions_title')}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t('auth:privacy_centre.sessions_description')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSignOutOtherDevices}
            disabled={signingOutOthers}
            className="inline-flex items-center justify-center px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-bold transition disabled:opacity-60 cursor-pointer shrink-0"
          >
            {signingOutOthers ? (
              <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
            ) : (
              <LogOut className="w-3.5 h-3.5 mr-1.5" />
            )}
            {t('auth:privacy_centre.sign_out_others_btn')}
          </button>
        </div>

        {sessionsMsg && (
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{sessionsMsg}</span>
          </div>
        )}

        {loadingSessions ? (
          <div className="py-6 flex justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-teal-600" />
          </div>
        ) : sessions.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center">
            {t('auth:privacy_centre.no_sessions')}
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-700">
            {sessions.map((sess) => (
              <li key={sess.id} className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div className="flex items-center gap-3">
                  <Laptop className="w-4 h-4 text-slate-400 shrink-0" />
                  <div>
                    <p className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <span>{sess.device_label}</span>
                      {sess.is_current && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300">
                          {t('auth:privacy_centre.current_device')}
                        </span>
                      )}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {t('auth:privacy_centre.last_active')}: {formatDate(sess.last_active_at)}
                    </p>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 4. Safe Account Deletion */}
      <section
        aria-labelledby="delete-account-heading"
        className="bg-rose-50/70 dark:bg-rose-950/20 rounded-2xl border border-rose-200 dark:border-rose-900/60 p-6 space-y-4"
      >
        <div className="flex items-start space-x-3">
          <div className="w-10 h-10 rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
            <Trash2 className="w-5 h-5" />
          </div>
          <div>
            <h2 id="delete-account-heading" className="text-base font-bold text-rose-900 dark:text-rose-200">
              {t('auth:privacy_centre.delete_title')}
            </h2>
            <p className="text-xs text-rose-800/80 dark:text-rose-300/80 mt-0.5">
              {t('auth:privacy_centre.delete_description')}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="p-3.5 rounded-xl bg-white/80 dark:bg-slate-900/60 border border-rose-200/70 dark:border-rose-800/50 space-y-1">
            <p className="font-bold text-slate-900 dark:text-white">{t('auth:privacy_centre.what_removed_title')}</p>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              {t('auth:privacy_centre.what_removed_desc')}
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-white/80 dark:bg-slate-900/60 border border-rose-200/70 dark:border-rose-800/50 space-y-1">
            <p className="font-bold text-slate-900 dark:text-white">{t('auth:privacy_centre.what_anonymised_title')}</p>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              {t('auth:privacy_centre.what_anonymised_desc')}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 gap-3 flex-wrap">
          <p className="text-[11px] text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>{t('auth:privacy_centre.delete_claim_rule')}</span>
          </p>
          <button
            type="button"
            onClick={() => {
              setDeleteError(null);
              setDeleteText('');
              setShowDeleteModal(true);
            }}
            className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs transition cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-500"
          >
            {t('auth:privacy_centre.delete_btn')}
          </button>
        </div>
      </section>

      {/* Delete confirmation dialog */}
      {showDeleteModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-rose-500/15 text-rose-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 id="delete-modal-title" className="text-base font-bold text-slate-900 dark:text-white">
                  {t('auth:privacy_centre.delete_modal_title')}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {t('auth:privacy_centre.delete_modal_desc')}
                </p>
              </div>
            </div>

            {deleteError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                {deleteError}
              </div>
            )}

            <form onSubmit={handleDeleteAccount} className="space-y-4">
              <div>
                <label
                  htmlFor="delete-confirm-input"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  {t('auth:privacy_centre.delete_confirm_prompt')}
                </label>
                <input
                  id="delete-confirm-input"
                  type="text"
                  value={deleteText}
                  onChange={(e) => setDeleteText(e.target.value)}
                  placeholder="DELETE MY ACCOUNT"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-white font-mono focus:ring-2 focus:ring-rose-500 outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowDeleteModal(false)}
                  disabled={isDeleting}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                >
                  {t('common:actions.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={isDeleting || deleteText.trim() !== 'DELETE MY ACCOUNT'}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50 flex items-center cursor-pointer"
                >
                  {isDeleting && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
                  {t('auth:privacy_centre.delete_confirm_btn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
