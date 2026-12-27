import { DynamicModule, Module, OnModuleDestroy } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Pool } from 'pg';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { UsersRepository } from './auth/users.repository';
import { AccessService } from './authz/access.service';
import { CredentialCodes } from './authorizations/credential-codes';
import { CommunityInvitationsController } from './authorizations/community-invitations.controller';
import { PortalController } from './authorizations/portal.controller';
import { PublicInvitationsController } from './authorizations/public-invitations.controller';
import { APP_CONFIG, AppConfig } from './config';
import { AnnouncementsController } from './announcements/announcements.controller';
import { AuditController, PlatformAuditController } from './audit/audit.controller';
import { LogbookController } from './logbook/logbook.controller';
import { AccessRulesController } from './platform/access-rules.controller';
import { CommunityPermissionsController } from './platform/community-permissions.controller';
import { AnalysisReportsController } from './reports/analysis.controller';
import { ReportsController } from './reports/reports.controller';
import { ConsultationRequestsController } from './consultations/consultation-requests.controller';
import { PortalConsultationsController } from './consultations/portal-consultations.controller';
import { Database } from './db/database';
import { BlockListController } from './guard/block-list.controller';
import { EmergenciesController } from './emergencies/emergencies.controller';
import { GuardEmergenciesController } from './emergencies/guard-emergencies.controller';
import { CommunityEventsController } from './events/community-events.controller';
import { EventsController } from './events/events.controller';
import { GuardEventsController } from './events/guard-events.controller';
import { InsuranceDocumentsController } from './insurance/insurance-documents.controller';
import { OwnFacePhotoController, PersonPhotoController } from './registry/person-photo.controller';
import { SectorsController } from './sectors/sectors.controller';
import { BrandController, PublicBrandController } from './platform/brand.controller';
import { CommunityProfileController } from './platform/community-profile.controller';
import { WorksController } from './works/works.controller';
import { LookupController } from './guard/lookup.controller';
import { HouseholdController } from './household/household.controller';
import { MovementsController } from './guard/movements.controller';
import { OfflineController } from './guard/offline.controller';
import { DeviceAgentController } from './devices/device-agent.controller';
import { DevicesController } from './devices/devices.controller';
import { ParcelsController } from './parcels/parcels.controller';
import { CheckpointCodes } from './patrols/checkpoint-codes';
import { PatrolSetupController } from './patrols/patrol-setup.controller';
import { PatrolsController } from './patrols/patrols.controller';
import { DutySlotsController } from './attendance/duty-slots.controller';
import { InfractionsController } from './infractions/infractions.controller';
import { PollsController } from './polls/polls.controller';
import { BillingController } from './billing/billing.controller';
import { FeesController } from './fees/fees.controller';
import { MercadoPagoClient } from './fees/mercadopago';
import { MercadoPagoWebhookController } from './fees/mercadopago-webhook.controller';
import { OnlinePaymentsController } from './fees/online-payments.controller';
import { PaymentSecrets } from './fees/payment-secrets';
import { DeviceSecrets } from './devices/device-secrets';
import { SecondFactorKeys } from './auth/second-factor';
import { RequestsController } from './requests/requests.controller';
import { AmenitiesController } from './amenities/amenities.controller';
import { WaitlistController } from './amenities/waitlist.controller';
import { GuardBookingsController } from './amenities/guard-bookings.controller';
import { GuardDashboardController } from './guard/dashboard.controller';
import { ShiftsController } from './guard/shifts.controller';
import { CommunitiesController } from './platform/communities.controller';
import { MembersController } from './platform/members.controller';
import { OrganizationsController } from './platform/organizations.controller';
import { RegistryImportController } from './registry/registry-import.controller';
import { LotMergeController } from './registry/lot-merge.controller';
import { RegistryEditController } from './registry/registry-edit.controller';
import { ThirdPartyController } from './registry/third-party.controller';
import { InsideHistoryController } from './guard/inside-history.controller';
import { PaymentReportsController } from './fees/payment-reports.controller';
import { RegistryController } from './registry/registry.controller';
import { PushController } from './push/push.controller';
import { PushService } from './push/push.service';
import { Mailer } from './mail/mailer';
import { AnnouncementNotices } from './push/announcement-notices';
import { StaffAlerts } from './push/staff-alerts';
import { RetentionSweep } from './platform/retention';
import { DocumentsController } from './documents/documents.controller';
import { PushKeys } from './push/web-push';

@Module({})
export class AppModule implements OnModuleDestroy {
  constructor(private readonly db: Database) {}

  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        AuthController,
        OrganizationsController,
        CommunitiesController,
        MembersController,
        RegistryController,
        RegistryEditController,
        LotMergeController,
        ThirdPartyController,
        InsideHistoryController,
        PaymentReportsController,
        RegistryImportController,
        HouseholdController,
        BlockListController,
        EmergenciesController,
        GuardEmergenciesController,
        WorksController,
        InsuranceDocumentsController,
        PersonPhotoController,
        OwnFacePhotoController,
        SectorsController,
        BrandController,
        PublicBrandController,
        CommunityProfileController,
        EventsController,
        CommunityEventsController,
        GuardEventsController,
        ShiftsController,
        LookupController,
        MovementsController,
        OfflineController,
        DevicesController,
        ParcelsController,
        RequestsController,
        PatrolSetupController,
        PatrolsController,
        DutySlotsController,
        InfractionsController,
        PollsController,
        FeesController,
        OnlinePaymentsController,
        MercadoPagoWebhookController,
        BillingController,
        AmenitiesController,
        WaitlistController,
        GuardBookingsController,
        GuardDashboardController,
        DeviceAgentController,
        PortalController,
        CommunityInvitationsController,
        PublicInvitationsController,
        ConsultationRequestsController,
        PortalConsultationsController,
        LogbookController,
        AnnouncementsController,
        ReportsController,
        AnalysisReportsController,
        AuditController,
        PlatformAuditController,
        AccessRulesController,
        CommunityPermissionsController,
        PushController,
    DocumentsController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: Database, useFactory: () => new Database(new Pool({ connectionString: config.databaseUrl })) },
        { provide: APP_GUARD, useClass: AuthGuard },
        // Las claves del QR y de los enlaces de invitación se derivan del secreto del servidor.
        { provide: CredentialCodes, useFactory: () => new CredentialCodes(config.jwtSecret) },
        { provide: CheckpointCodes, useFactory: () => new CheckpointCodes(config.jwtSecret) },
        // Las credenciales de cobro de cada barrio se guardan cifradas con otra clave derivada.
        { provide: PaymentSecrets, useFactory: () => new PaymentSecrets(config.jwtSecret) },
        { provide: DeviceSecrets, useFactory: () => new DeviceSecrets(config.jwtSecret) },
        { provide: SecondFactorKeys, useFactory: () => new SecondFactorKeys(config.jwtSecret) },
        // La clave con que el servidor firma los avisos al teléfono, también derivada del secreto.
        { provide: PushKeys, useFactory: () => new PushKeys(config.jwtSecret) },
        PushService,
        Mailer,
        AnnouncementNotices,
        StaffAlerts,
        RetentionSweep,
        MercadoPagoClient,
        UsersRepository,
        AccessService,
      ],
    };
  }

  async onModuleDestroy(): Promise<void> {
    await this.db.close();
  }
}
