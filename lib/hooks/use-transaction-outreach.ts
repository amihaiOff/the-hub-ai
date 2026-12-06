'use client';

import { useQuery } from '@tanstack/react-query';
import { buildAskPartnerWaLink } from '@/lib/utils/whatsapp';
import type { BudgetPayee, BudgetTransaction } from '@/lib/utils/budget';

export interface PartnerContact {
  id: string;
  name: string;
  phone: string;
}

const openExternal = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');

/** "Ask partner on WhatsApp" + "search payee on the web" for one transaction. */
export function useTransactionOutreach(transaction: BudgetTransaction, payees: BudgetPayee[]) {
  const partnerContacts =
    useQuery({
      queryKey: ['settings', 'partner-contacts'],
      queryFn: async () => {
        const res = await fetch('/api/settings/partner-contacts');
        const data = await res.json();
        if (!data.success) throw new Error(data.error);
        return data.data as PartnerContact[];
      },
      staleTime: 5 * 60 * 1000,
    }).data ?? [];

  const payeeName = payees.find((p) => p.id === transaction.payeeId)?.name ?? null;
  const payeeForSearch = payeeName ?? transaction.notes ?? null;

  const askContact = (phone: string) =>
    openExternal(
      buildAskPartnerWaLink({
        partnerPhone: phone,
        payee: payeeForSearch ?? '(no payee)',
        amountIls: Number(transaction.amountIls),
        date: transaction.transactionDate,
      })
    );

  const searchPayee = () => {
    if (payeeForSearch)
      openExternal(`https://www.google.com/search?q=${encodeURIComponent(payeeForSearch)}`);
  };

  return { partnerContacts, payeeForSearch, askContact, searchPayee };
}
