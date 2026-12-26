import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Política de privacidad' };

/** La versión de este texto. La API la guarda con cada consentimiento (`PRIVACY_POLICY_VERSION`). */
const VERSION = '26 de diciembre de 2026';

/**
 * Política de privacidad de SurPass, a la vista sin sesión (Ley 25.326 de Protección de los Datos
 * Personales). Si cambia el texto, cambia también la versión en la API.
 */
export default function PrivacyPage() {
  return (
    <main className="contenido pila legal" style={{ maxWidth: '46rem', margin: '0 auto', padding: '2rem 1.25rem' }}>
      <h1>Política de privacidad</h1>
      <p className="apagado">Versión del {VERSION}.</p>

      <h2>Quién trata tus datos</h2>
      <p>
        El responsable de tus datos es la administración del barrio, country o club donde vivís, trabajás o
        entrás. Sistemas Informáticos del Sur provee SurPass y guarda los datos por cuenta del barrio: no los
        usa para otra cosa, no los vende ni los cede.
      </p>

      <h2>Qué datos se guardan y para qué</h2>
      <ul>
        <li>
          <strong>Padrón:</strong> nombre, documento, fecha de nacimiento, teléfono, UF y vehículos, para saber
          quién puede entrar y avisarle a la UF.
        </li>
        <li>
          <strong>Ingresos y salidas:</strong> quién entró, cuándo, por qué acceso y quién lo autorizó. Es la
          razón de ser del sistema y se guarda como constancia de seguridad.
        </li>
        <li>
          <strong>Fotos del puesto:</strong> la guardia puede sacar una foto al registrar un ingreso. Se guardan
          los días que elige el barrio y después se borran solas.
        </li>
        <li>
          <strong>Foto para el facial:</strong> es un dato biométrico. Se carga solo con tu consentimiento
          expreso, sirve solo para reconocerte en los faciales del acceso y la podés borrar cuando quieras desde
          «Mi foto». Si la borrás, entrás por la guardia como siempre.
        </li>
        <li>
          <strong>Invitaciones:</strong> los datos de tus invitados que cargás vos o que cargan ellos, para que
          la guardia los reconozca.
        </li>
        <li>
          <strong>Cuenta:</strong> correo y contraseña (guardada de forma que nadie la puede leer) para ingresar.
        </li>
      </ul>

      <h2>Quién los ve</h2>
      <p>
        Cada persona ve solo lo que su rol necesita: la guardia, lo del acceso; la administración, lo del barrio;
        vos, lo de tu UF. Los datos de un barrio nunca se mezclan con los de otro, y cada cambio y cada planilla que se
        descarga quedan anotados en la auditoría.
      </p>

      <h2>Tus derechos</h2>
      <p>
        Podés pedir a la administración de tu barrio ver, corregir o borrar tus datos (artículos 14 a 16 de la
        Ley 25.326). El acceso es gratuito cada seis meses, salvo un interés legítimo. Lo que es constancia de
        seguridad, como un ingreso ya registrado, no se borra pero sí se corrige con un registro nuevo.
      </p>
      <p>
        La Agencia de Acceso a la Información Pública, órgano de control de la Ley 25.326, atiende las denuncias
        y reclamos por incumplimiento de las normas sobre protección de datos personales.
      </p>

      <p>
        <Link href="/ingresar">Volver al ingreso</Link>
      </p>
    </main>
  );
}
