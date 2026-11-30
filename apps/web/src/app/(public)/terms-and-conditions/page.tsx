import { FileText } from 'lucide-react';
import dynamic from 'next/dynamic';
import Navbar from '@/components/landing/Navbar';
import Footer from '@/components/landing/Footer';
import { buildManagedPageMetadata } from '@/lib/site-page-seo';

const TermsAndConditionsAccordions = dynamic(() => import('./TermsAndConditionsAccordions'), {
  loading: () => (
    <div className="space-y-5" aria-busy="true" aria-label="Loading terms">
      <div className="h-14 animate-pulse rounded-2xl bg-gray-100" />
      <div className="h-14 animate-pulse rounded-2xl bg-gray-100" />
      <div className="h-14 animate-pulse rounded-2xl bg-gray-100" />
    </div>
  ),
});

export const revalidate = 86400;

export async function generateMetadata() {
  return buildManagedPageMetadata('/terms-and-conditions');
}

export default function TermsAndConditionsPage() {
  return (
    <>
      <Navbar />
      <main className="min-h-screen bg-gradient-to-b from-gray-50 to-white pt-20 sm:pt-24">
        <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-12">
          <div className="mb-8 text-center">
            <div className="mb-4 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-600">
              <FileText className="h-7 w-7 text-white" />
            </div>
            <h1 className="text-2xl font-bold text-gray-900 sm:text-3xl">Terms &amp; Conditions</h1>
            <p className="mt-2 text-sm text-gray-500">Effective Date: March 2026</p>
          </div>
          <TermsAndConditionsAccordions />
        </div>
      </main>
      <Footer />
    </>
  );
}