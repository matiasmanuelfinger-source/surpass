import type { Metadata } from 'next';
import { Portada } from '@/components/brand';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Ingresar' };

export default function LoginPage() {
  return (
    <Portada>
      <LoginForm />
    </Portada>
  );
}
