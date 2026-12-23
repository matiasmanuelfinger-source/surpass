import { sizeText } from "@/components/insurance-documents";
import type { AnnouncementAttachment } from "@/lib/types";

/** El adjunto de un comunicado: se abre en otra pestaña, servido por la API. */
export function AttachmentLink({
  href,
  attachment,
}: {
  href: string;
  attachment: AnnouncementAttachment;
}) {
  const kind = attachment.contentType === "application/pdf" ? "PDF" : "foto";
  return (
    <a
      className="boton chico secundario"
      href={href}
      target="_blank"
      rel="noopener"
    >
      Abrir el adjunto: {attachment.fileName ?? kind} (
      {sizeText(attachment.size)})
    </a>
  );
}
