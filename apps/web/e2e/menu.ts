import { Page } from '@playwright/test';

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
