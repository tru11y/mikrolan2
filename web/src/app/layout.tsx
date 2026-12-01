import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from '@/lib/providers';

// NOTE: icon.png / apple-icon.png / opengraph-image.png sont des placeholders
// dérivés du logo mobile, en attendant l'identité de marque définitive (designer).
// Next (app-router) les expose automatiquement, aucune config metadata requise ici.
export const metadata: Metadata = {
  title: 'MikroLan — Console',
  description: 'Console web MikroLan : gestion des routeurs MikroTik, tickets, forfaits et paiements.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
