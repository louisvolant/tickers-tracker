'use client';

import React, { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useI18n } from '@/context/I18nContext';
import { beginStandaloneGoogleLogin, isStandaloneApp } from '@/lib/pwaLogin';
import { X, Lock, Mail, User, AlertCircle, Loader2 } from 'lucide-react';

export function AuthModal() {
  const { authModalOpen, authModalTab, closeAuthModal, openAuthModal, login, register } = useAuth();
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // A modal must be dismissible with Escape, not only by hitting the tiny X.
  useEffect(() => {
    if (!authModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeAuthModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authModalOpen, closeAuthModal]);

  if (!authModalOpen) return null;

  // In an installed home-screen app (iOS standalone), a plain navigation to
  // /api/auth/google would end in Safari, whose cookie jar is isolated from
  // the app: the session would never come back. Start the ticket relay
  // instead, so the app itself redeems the signed session.
  const handleGoogleClick = (e: React.MouseEvent) => {
    if (isStandaloneApp()) {
      e.preventDefault();
      beginStandaloneGoogleLogin();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      if (authModalTab === 'login') {
        const res = await login(email, password);
        if (!res.success) {
          setError(res.error || 'Failed to sign in');
        }
      } else {
        const res = await register(email, password, username);
        if (!res.success) {
          setError(res.error || 'Failed to register');
        }
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
      <div
        role="dialog"
        aria-modal="true"
        className="relative w-full max-w-md rounded-2xl bg-slate-900 border border-slate-800 p-6 shadow-2xl"
      >
        <button
          onClick={closeAuthModal}
          className="absolute top-4 right-4 p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition"
          aria-label={t('auth.closeModal')}
        >
          <X className="w-5 h-5" />
        </button>

        {/* Tab selection */}
        <div className="flex border-b border-slate-800 mb-6">
          <button
            onClick={() => {
              openAuthModal('login');
              setError(null);
            }}
            className={`flex-1 pb-3 text-sm font-semibold transition border-b-2 ${
              authModalTab === 'login'
                ? 'border-emerald-500 text-emerald-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            {t('auth.tabLogin')}
          </button>
          <button
            onClick={() => {
              openAuthModal('register');
              setError(null);
            }}
            className={`flex-1 pb-3 text-sm font-semibold transition border-b-2 ${
              authModalTab === 'register'
                ? 'border-emerald-500 text-emerald-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            {t('auth.tabRegister')}
          </button>
        </div>

        {error && (
          <div className="mb-4 flex items-center gap-2 p-3 text-sm text-red-400 bg-red-950/40 border border-red-800/60 rounded-xl">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Google OAuth Button */}
        <a
          href="/api/auth/google"
          onClick={handleGoogleClick}
          rel="nofollow"
          className="w-full flex items-center justify-center gap-3 py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-750 text-white font-medium text-sm border border-slate-700 hover:border-slate-600 transition shadow-sm mb-5"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24">
            <path
              fill="#4285F4"
              d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
            />
            <path
              fill="#34A853"
              d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
            />
            <path
              fill="#FBBC05"
              d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
            />
            <path
              fill="#EA4335"
              d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
            />
          </svg>
          {t('auth.googleBtn')}
        </a>

        {/* Left-aligned section heading. The old version used `justify-center`
            with a `w-full` line as a flex sibling: the line took 100% of the
            container and the shrinkable span was squeezed below its text width,
            so the label wrapped. Here the label is `shrink-0 whitespace-nowrap`
            and only the trailing rule flexes. */}
        <div className="flex items-center gap-3 mb-5">
          <span className="shrink-0 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            {t('auth.emailDivider')}
          </span>
          <span className="h-px flex-1 bg-slate-800" aria-hidden="true" />
        </div>

        {/* Credentials Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {authModalTab === 'register' && (
            <div>
              <label htmlFor="auth-username" className="block text-xs font-medium text-slate-300 mb-1.5">{t('auth.usernameLabel')}</label>
              <div className="relative">
                <User className="absolute left-3 top-3 w-4 h-4 text-slate-500" />
                <input
                  id="auth-username"
                  type="text"
                  required
                  autoComplete="username"
                  placeholder="johndoe"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 bg-slate-950/60 border border-slate-800 rounded-xl text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300 mb-1.5">{t('auth.emailLabel')}</label>
            <div className="relative">
              <Mail className="absolute left-3 top-3 w-4 h-4 text-slate-500" />
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                placeholder="name@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 bg-slate-950/60 border border-slate-800 rounded-xl text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
              />
            </div>
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1.5">{t('auth.passwordLabel')}</label>
            <div className="relative">
              <Lock className="absolute left-3 top-3 w-4 h-4 text-slate-500" />
              <input
                id="auth-password"
                type="password"
                required
                autoComplete={authModalTab === 'login' ? 'current-password' : 'new-password'}
                minLength={6}
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 bg-slate-950/60 border border-slate-800 rounded-xl text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
              />
            </div>
            {authModalTab === 'register' && (
              <span className="text-[11px] text-slate-500 mt-1 block">{t('auth.passwordHint')}</span>
            )}
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm transition flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 disabled:opacity-50 cursor-pointer"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : authModalTab === 'login' ? (
              t('auth.loginBtn')
            ) : (
              t('auth.registerBtn')
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
