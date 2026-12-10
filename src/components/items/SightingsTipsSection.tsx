import React, { useState, useEffect } from 'react';
import {
  Camera,
  CheckCircle2,
  Eye,
  Flag,
  Loader2,
  Lock,
  MapPin,
  Send,
  ShieldAlert,
  ThumbsUp,
  XCircle,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { Item } from '@/types';
import { formatRelativeTime } from '@/lib/utils';
import { apiFetchJson } from '@/lib/api';

interface SightingTip {
  id: string;
  item_id: string;
  message: string;
  approximate_place: string;
  photo_url: string | null;
  status: 'pending' | 'helpful' | 'dismissed' | 'reported';
  is_reported: boolean;
  created_at: string;
  reporter?: {
    id: string;
    full_name: string | null;
  };
}

interface SightingsTipsSectionProps {
  item: Item;
  isOwner: boolean;
}

export const SightingsTipsSection: React.FC<SightingsTipsSectionProps> = ({ item, isOwner }) => {
  const { t } = useTranslation(['item', 'common']);
  const { user, isAuthenticated } = useAuth();

  // Only applicable to lost reports
  if (item.type !== 'lost') return null;

  // Owner Inbox State
  const [tips, setTips] = useState<SightingTip[]>([]);
  const [isLoadingTips, setIsLoadingTips] = useState(false);
  const [tipsError, setTipsError] = useState<string | null>(null);
  const [updatingTipId, setUpdatingTipId] = useState<string | null>(null);
  const [reportingTipId, setReportingTipId] = useState<string | null>(null);
  const [reportReason, setReportReason] = useState('');

  // Visitor Submission State
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [tipMessage, setTipMessage] = useState('');
  const [approxPlace, setApproxPlace] = useState('');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const loadOwnerTips = async () => {
    if (!isOwner || !isAuthenticated) return;
    setIsLoadingTips(true);
    setTipsError(null);
    try {
      const session = (await supabase?.auth.getSession())?.data.session;
      if (!session?.access_token) {
        setIsLoadingTips(false);
        return;
      }
      const res = await apiFetchJson<{ tips?: SightingTip[] }>(`/api/items/${item.id}/tips`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (res.ok && res.data) {
        setTips(res.data.tips || []);
      } else if (res.error) {
        setTipsError(res.error);
      }
    } catch {
      setTipsError(t('item:tips.load_error', 'Unable to load sighting tips right now.'));
    } finally {
      setIsLoadingTips(false);
    }
  };

  useEffect(() => {
    if (isOwner && isAuthenticated) {
      loadOwnerTips();
    }
  }, [item.id, isOwner, isAuthenticated]);

  const handleTipSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (tipMessage.trim().length < 5) {
      setSubmitError(t('item:tips.validation_message', 'Please describe briefly what you saw (at least 5 characters).'));
      return;
    }
    if (approxPlace.trim().length < 2) {
      setSubmitError(t('item:tips.validation_place', 'Please enter an approximate location.'));
      return;
    }

    setIsSubmitting(true);
    try {
      let uploadedPhotoUrl: string | null = null;
      if (photoFile && supabase && user) {
        const ext = photoFile.name.split('.').pop() || 'jpg';
        const path = `sighting-tips/${item.id}/${user.id}_${Date.now()}.${ext}`;
        const { error: upErr } = await supabase.storage
          .from('item-images')
          .upload(path, photoFile, { cacheControl: '3600', upsert: false });
        if (!upErr) {
          const { data: pub } = supabase.storage.from('item-images').getPublicUrl(path);
          uploadedPhotoUrl = pub.publicUrl;
        }
      }

      const session = (await supabase?.auth.getSession())?.data.session;
      const res = await apiFetchJson<any>(`/api/items/${item.id}/tips`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({
          message: tipMessage.trim(),
          approximate_place: approxPlace.trim(),
          photo_url: uploadedPhotoUrl,
        }),
      });

      if (!res.ok) {
        throw new Error(res.error || 'Failed to submit sighting tip');
      }

      setSubmitSuccess(true);
      setTipMessage('');
      setApproxPlace('');
      setPhotoFile(null);
      setIsFormOpen(false);
    } catch (err: any) {
      setSubmitError(err?.message || t('item:tips.submit_error', 'Could not send sighting tip. Please try again.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setSubmitError(t('item:tips.photo_too_large', 'Photo must be smaller than 5 MB.'));
      return;
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setSubmitError(t('item:tips.photo_invalid_type', 'Only JPG, PNG, or WEBP images are allowed.'));
      return;
    }
    setSubmitError(null);
    setPhotoFile(file);
  };

  const handleUpdateTipStatus = async (tipId: string, status: 'helpful' | 'dismissed') => {
    setUpdatingTipId(tipId);
    try {
      const session = (await supabase?.auth.getSession())?.data.session;
      const res = await apiFetchJson<any>(`/api/items/tips/${tipId}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        setTips((prev) => prev.map((tp) => (tp.id === tipId ? { ...tp, status } : tp)));
      }
    } finally {
      setUpdatingTipId(null);
    }
  };

  const handleReportTip = async (tipId: string) => {
    if (reportReason.trim().length < 3) return;
    setUpdatingTipId(tipId);
    try {
      const session = (await supabase?.auth.getSession())?.data.session;
      const res = await apiFetchJson<any>(`/api/items/tips/${tipId}/report`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ reason: reportReason.trim() }),
      });
      if (res.ok) {
        setTips((prev) =>
          prev.map((tp) => (tp.id === tipId ? { ...tp, is_reported: true, status: 'reported' } : tp))
        );
        setReportingTipId(null);
        setReportReason('');
      }
    } finally {
      setUpdatingTipId(null);
    }
  };

  // Non-owner view: Private "I may have seen this" tip trigger & form (never shows anyone else's tips)
  if (!isOwner) {
    if (item.status === 'returned' || item.status === 'closed') return null;

    return (
      <section
        aria-labelledby="sightings-tip-heading"
        className="p-5 rounded-2xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/60 space-y-3"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="p-2 rounded-xl bg-blue-100 dark:bg-blue-900/60 text-blue-700 dark:text-blue-300 shrink-0">
              <Eye className="w-4 h-4" />
            </div>
            <div>
              <h3 id="sightings-tip-heading" className="text-sm font-bold text-slate-900 dark:text-white">
                {t('item:tips.public_title', 'Spotted this item somewhere?')}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 flex items-center gap-1">
                <Lock className="w-3 h-3 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>
                  {t('item:tips.public_subtitle', 'Send a private tip to the owner. Tips are never shown publicly.')}
                </span>
              </p>
            </div>
          </div>

          {!isFormOpen && !submitSuccess && (
            <button
              type="button"
              onClick={() => setIsFormOpen(true)}
              disabled={!isAuthenticated}
              className="shrink-0 px-3 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white transition disabled:opacity-50 cursor-pointer"
            >
              {isAuthenticated
                ? t('item:tips.cta_button', 'I may have seen this')
                : t('item:tips.login_required', 'Log in to send a tip')}
            </button>
          )}
        </div>

        {submitSuccess && (
          <div
            role="status"
            className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              {t('item:tips.submit_success', 'Your private sighting tip was sent directly to the report owner.')}
            </span>
          </div>
        )}

        {isFormOpen && isAuthenticated && (
          <form onSubmit={handleTipSubmit} className="space-y-3 pt-2 border-t border-blue-200/70 dark:border-blue-900/60">
            {submitError && (
              <div
                role="alert"
                className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2"
              >
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{submitError}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="tip-approx-place"
                className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
              >
                {t('item:tips.place_label', 'Approximate Place Seen *')}
              </label>
              <div className="relative">
                <MapPin className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  id="tip-approx-place"
                  type="text"
                  value={approxPlace}
                  onChange={(e) => setApproxPlace(e.target.value)}
                  maxLength={160}
                  placeholder={t('item:tips.place_placeholder', 'e.g. Near Indiranagar Metro East gate')}
                  className="w-full pl-8 pr-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                  required
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="tip-message"
                className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
              >
                {t('item:tips.message_label', 'Sighting Details *')}
              </label>
              <textarea
                id="tip-message"
                rows={3}
                value={tipMessage}
                onChange={(e) => setTipMessage(e.target.value)}
                maxLength={500}
                placeholder={t('item:tips.message_placeholder', 'Describe when you saw it, what it was near, or who was holding it...')}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                required
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer hover:bg-slate-50">
                <Camera className="w-3.5 h-3.5 text-blue-600" />
                <span>{photoFile ? photoFile.name : t('item:tips.photo_label', 'Add Optional Photo')}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handlePhotoSelect}
                  className="sr-only"
                />
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsFormOpen(false)}
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {t('common:actions.cancel', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60 cursor-pointer"
                >
                  {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>{t('item:tips.submit_btn', 'Send Private Tip')}</span>
                </button>
              </div>
            </div>
          </form>
        )}
      </section>
    );
  }

  // Owner View: Private Inbox of Sighting Tips
  return (
    <section
      aria-labelledby="owner-tips-heading"
      className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-sm space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="p-2 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400">
            <Eye className="w-4 h-4" />
          </span>
          <div>
            <h3 id="owner-tips-heading" className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
              {t('item:tips.owner_inbox_title', 'Private Sighting Tips')} ({tips.length})
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t('item:tips.owner_inbox_subtitle', 'Only visible to you. Mark helpful tips or dismiss/report spam.')}
            </p>
          </div>
        </div>
      </div>

      {tipsError && (
        <div role="alert" className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300">
          {tipsError}
        </div>
      )}

      {isLoadingTips ? (
        <div className="py-4 flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>{t('common:actions.loading', 'Loading...')}</span>
        </div>
      ) : tips.length === 0 ? (
        <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200/70 dark:border-slate-700/70 text-xs text-slate-500 dark:text-slate-400">
          {t('item:tips.empty_state', 'No sighting tips yet. When community members spot something, their private tips will appear here.')}
        </div>
      ) : (
        <div className="space-y-3">
          {tips.map((tip) => (
            <div
              key={tip.id}
              className={`p-4 rounded-xl border text-xs space-y-2.5 ${
                tip.status === 'helpful'
                  ? 'bg-emerald-50/60 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-900/60'
                  : tip.status === 'dismissed'
                  ? 'bg-slate-50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800 opacity-70'
                  : 'bg-slate-50/80 dark:bg-slate-900/60 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-slate-800 dark:text-slate-200">
                  <MapPin className="w-3.5 h-3.5 text-teal-600" />
                  <span>{tip.approximate_place}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-slate-400">{formatRelativeTime(tip.created_at)}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                      tip.status === 'helpful'
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                        : tip.status === 'dismissed'
                        ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-400'
                        : tip.status === 'reported'
                        ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                        : 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300'
                    }`}
                  >
                    {t(`item:tips.status_${tip.status}`, tip.status)}
                  </span>
                </div>
              </div>

              <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{tip.message}</p>

              {tip.photo_url && (
                <a href={tip.photo_url} target="_blank" rel="noopener noreferrer" className="inline-block">
                  <img
                    src={tip.photo_url}
                    alt={t('item:tips.photo_alt', 'Sighting tip attachment')}
                    width={160}
                    height={110}
                    loading="lazy"
                    className="w-40 h-28 object-cover rounded-lg border border-slate-200 dark:border-slate-700"
                  />
                </a>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={updatingTipId === tip.id || tip.status === 'helpful'}
                  onClick={() => handleUpdateTipStatus(tip.id, 'helpful')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 font-semibold disabled:opacity-50 cursor-pointer"
                >
                  <ThumbsUp className="w-3 h-3" />
                  <span>{t('item:tips.mark_helpful', 'Helpful')}</span>
                </button>
                <button
                  type="button"
                  disabled={updatingTipId === tip.id || tip.status === 'dismissed'}
                  onClick={() => handleUpdateTipStatus(tip.id, 'dismissed')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300 font-semibold disabled:opacity-50 cursor-pointer"
                >
                  <XCircle className="w-3 h-3" />
                  <span>{t('item:tips.dismiss', 'Dismiss')}</span>
                </button>
                {!tip.is_reported && (
                  <button
                    type="button"
                    onClick={() => setReportingTipId(reportingTipId === tip.id ? null : tip.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40 font-semibold cursor-pointer"
                  >
                    <Flag className="w-3 h-3" />
                    <span>{t('item:tips.report_abuse', 'Report Abuse')}</span>
                  </button>
                )}
              </div>

              {reportingTipId === tip.id && (
                <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
                  <input
                    type="text"
                    value={reportReason}
                    onChange={(e) => setReportReason(e.target.value)}
                    placeholder={t('item:tips.report_reason_placeholder', 'Explain why this tip is spam or abusive...')}
                    className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => handleReportTip(tip.id)}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs cursor-pointer"
                  >
                    {t('common:actions.submit', 'Submit')}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
