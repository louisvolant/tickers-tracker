'use client';

import React from 'react';
import { I18nProvider } from '@/context/I18nContext';
import { AuthProvider } from '@/context/AuthContext';
import { CurrencyProvider } from '@/context/CurrencyContext';
import { TickerDetailsPage } from './TickerDetailsPage';

export function TickerDetailsApp({ symbol }: { symbol: string }) {
  return (
    <I18nProvider>
      <AuthProvider>
        <CurrencyProvider>
          <TickerDetailsPage symbol={symbol} />
        </CurrencyProvider>
      </AuthProvider>
    </I18nProvider>
  );
}
