'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Car, Loader2 } from 'lucide-react';
import type { PublicBrandModelCard } from '@/lib/popular-brand-models';

const DEFAULT_CAR_IMAGE = '/media/car-brands-images/default-car.png';

type Props = {
  brandName: string;
  brandSlug: string;
};

function ModelImage({
  src,
  fallback,
  alt,
}: {
  src: string;
  fallback?: string;
  alt: string;
}) {
  const [current, setCurrent] = useState(src);

  useEffect(() => {
    setCurrent(src);
  }, [src]);

  return (
    <img
      src={current}
      alt={alt}
      className="max-h-full max-w-full object-contain transition duration-300 group-hover:scale-105"
      onError={() => {
        if (fallback && current !== fallback) setCurrent(fallback);
        else if (current !== DEFAULT_CAR_IMAGE) setCurrent(DEFAULT_CAR_IMAGE);
      }}
    />
  );
}

function ModelGridSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-6">
      {Array.from({ length: 12 }).map((_, i) => (
        <div key={i} className="h-[140px] animate-pulse rounded-2xl border border-gray-100 bg-gray-50 sm:h-[156px]" />
      ))}
    </div>
  );
}

export default function BrandModelGrid({ brandName, brandSlug }: Props) {
  const [models, setModels] = useState<PublicBrandModelCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(false);
      try {
        const res = await fetch(`/api/public/brand-models?slug=${encodeURIComponent(brandSlug)}`);
        if (!res.ok) throw new Error('fetch failed');
        const json = (await res.json()) as { models?: PublicBrandModelCard[] };
        const rows = Array.isArray(json.models) ? json.models : [];
        if (!cancelled) setModels(rows);
      } catch {
        if (!cancelled) {
          setError(true);
          setModels([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [brandSlug]);

  if (loading) {
    return (
      <div aria-busy="true" aria-label="Loading car models">
        <div className="mb-3 flex items-center justify-center gap-2 text-sm text-gray-500">
          <Loader2 className="h-4 w-4 animate-spin text-brand-primary" />
          Loading {brandName} models…
        </div>
        <ModelGridSkeleton />
      </div>
    );
  }

  if (error || models.length === 0) {
    return (
      <p className="rounded-xl border border-gray-100 bg-gray-50 px-4 py-6 text-center text-sm text-gray-600">
        Models could not be loaded right now.{' '}
        <Link href="/book-service" className="font-semibold text-brand-primary hover:underline">
          Book service
        </Link>{' '}
        and choose your {brandName} model manually.
      </p>
    );
  }

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-6">
      {models.map((model) => (
        <Link
          key={model.id}
          href={model.bookUrl}
          className="group flex flex-col overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm transition-all duration-300 hover:-translate-y-1 hover:border-brand-primary/40 hover:shadow-lg"
        >
          <div className="flex h-24 items-center justify-center bg-gradient-to-b from-slate-50 to-white p-2.5 sm:h-28 sm:p-3 md:h-32">
            <ModelImage
              src={model.imageUrl}
              fallback={model.fallbackImageUrl}
              alt={model.fullDisplayName || `${brandName} ${model.displayName}`}
            />
          </div>
          <div className="flex min-h-[44px] items-start justify-between gap-1 border-t border-gray-100 px-2 py-2 sm:min-h-[48px] sm:px-3 sm:py-2.5">
            <span className="line-clamp-2 text-[10px] font-bold leading-tight text-brand-secondary group-hover:text-brand-primary sm:text-xs md:text-sm">
              {model.fullDisplayName || `${brandName} ${model.displayName}`}
            </span>
            <Car className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-primary opacity-0 transition group-hover:opacity-100 sm:h-4 sm:w-4" />
          </div>
        </Link>
      ))}
    </div>
  );
}