import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Portada } from '@/components/brand';
import type { PublicBrand } from '@/lib/types';
import { publicApiGet } from '@/server/api';
import { LoginForm } from '../login-form';

const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

async function brandOf(barrio: string): Promise<PublicBrand | null> {
  return SLUG.test(barrio) ? publicApiGet<PublicBrand>(`/public/brand/${barrio}`) : null;
}

export async function generateMetadata({ params }: { params: Promise<{ barrio: string }> }): Promise<Metadata> {
  const brand = await brandOf((await params).barrio);
  return { title: brand ? `Ingresar a ${brand.name}` : 'Ingresar' };
}

/** Pantalla de ingreso de un barrio, con su nombre, sus colores y su logo. */
export default async function CommunityLoginPage({ params }: { params: Promise<{ barrio: string }> }) {
  const { barrio } = await params;
  const brand = await brandOf(barrio);
  if (!brand) notFound();
  return (
    <Portada
      brand={{
        name: brand.name,
        color: brand.color,
        accent: brand.accent,
        logoSrc: brand.logoVersion ? `/ingresar/${barrio}/logo?v=${brand.logoVersion}` : null,
      }}
    >
      <LoginForm notice={null} />
    </Portada>
  );
}
