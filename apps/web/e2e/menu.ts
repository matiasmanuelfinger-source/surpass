import { Page, expect } from '@playwright/test';

/** Por debajo de este ancho (52rem) las secciones están detrás del botón «Menú». */
const PHONE_WIDTH = 832;

/**
 * Va a una sección del menú. En el teléfono primero abre el menú con su botón, como haría la
 * persona; elegir la sección lo vuelve a cerrar.
 */
export async function goTo(page: Page, section: string): Promise<void> {
  if ((page.viewportSize()?.width ?? 1280) <= PHONE_WIDTH) {
    await page.getByRole('button', { name: 'Menú', exact: true }).click();
  }
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: section, exact: true }).click();
}

/**
 * Al ingresar, la administración y los vecinos caen en su inicio. Desde ahí, como haría la persona,
 * va a la sección con la que sigue el recorrido.
 */
export async function fromHome(page: Page, section: string): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: /^(Hola, |Hoy en )/ })).toBeVisible();
  await goTo(page, section);
  await expect(page.getByRole('heading', { name: section, level: 1 })).toBeVisible();
}

/** Abre el formulario para cargar algo nuevo, que queda plegado detrás de su botón cuando ya hay algo cargado. */
export async function openNew(page: Page, label: string): Promise<void> {
  const button = page.locator('details.nuevo-item > summary', { hasText: label });
  const open = await button.evaluate((el) => (el.parentElement as HTMLDetailsElement).open);
  if (!open) await button.click();
}
