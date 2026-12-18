'use client';

import React from 'react';
import { I18nProvider } from '@/context/I18nContext';
import { AuthProvider } from '@/context/AuthContext';
import { CurrencyProvider } from '@/context/CurrencyContext';
import { Dashboard } from './Dashboard';

export function HomeApp() {
  return (
    <I18nProvider>
      <AuthProvider>
        <CurrencyProvider>
          <Dashboard />
        </CurrencyProvider>
      </AuthProvider>
    </I18nProvider>
  );
}
