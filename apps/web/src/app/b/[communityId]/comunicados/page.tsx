import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { can } from "@/lib/labels";
import type { AnnouncementFeed, AnnouncementManage } from "@/lib/types";
import { apiGet, getCommunity } from "@/server/api";
import { AnnouncementsAdmin } from "./announcements-admin";
import { AnnouncementsFeed } from "./announcements-feed";

export const metadata: Metadata = { title: "Comunicados" };

/**
 * Comunicados del barrio. La administración los redacta y ve quién los leyó; el vecino los lee.
 * Qué puede cada uno lo decide la API.
 */
export default async function AnnouncementsPage({
  params,
}: {
  params: Promise<{ communityId: string }>;
}) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  const base = `/communities/${communityId}/announcements`;

  if (can.publishAnnouncements(community.actions)) {
    const initial = await apiGet<AnnouncementManage>(`${base}/manage`);
    return <AnnouncementsAdmin communityId={communityId} initial={initial} />;
  }
  if (can.readAnnouncements(community.actions)) {
    const initial = await apiGet<AnnouncementFeed>(base);
    return (
      <AnnouncementsFeed
        communityId={communityId}
        communityName={community.name}
        initial={initial}
      />
    );
  }
  notFound();
}
