import { Module, DynamicModule } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { HealthModule } from './health/health.module';
import { ConfigModule, ConfigService } from '@nestjs/config';
import config from './config';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { graphqlOptions } from './graphql-options';
import { DampLabServicesModule } from './services/damplab-services.module';
import { ParameterSetsModule } from './parameter-sets/parameter-sets.module';
import { CatalogExportModule } from './catalog-export/catalog-export.module';
import { MongooseModule } from '@nestjs/mongoose';
import { WorkflowModule } from './workflow/workflow.module';
import { CategoriesModule } from './categories/categories.module';
import { BundlesModule } from './bundles/bundles.module';
import { JobModule } from './job/job.module';
import { SOWModule } from './sow/sow.module';
import { SowPresetModule } from './sow-preset/sow-preset.module';
import { ResetModule } from './reset/reset.module';
import { CommentModule } from './comment/comment.module';
import { AnnouncementModule } from './announcements/announcement.module';
import { TrainingModule } from './training/training.module';
import { TemplateModule } from './template/template.module';
import { BugReportModule } from './bug-report/bug-report.module';
import { NotionBugsModule } from './notion-bugs/notion-bugs.module';
import { CustomerManagementModule } from './customer-management/customer-management.module';
import { CustomerProfileModule } from './customer-profile/customer-profile.module';
import { ActivityModule } from './activity/activity.module';
import { InvoiceModule } from './invoice/invoice.module';
import { JobPaymentModule } from './job-payment/job-payment.module';
import { InventoryModule } from './inventory/inventory.module';
import { AgentModule } from './agent/agent.module';
import { ProtocolsModule } from './protocols/protocols.module';
import { BookingModule } from './booking/booking.module';
import { UsageBillingModule } from './usage-billing/usage-billing.module';
import { ApiKeyModule } from './api-key/api-key.module';
import { StationModule } from './station/station.module';
import { ProtocolMapModule } from './protocol-map/protocol-map.module';
import { NotificationModule } from './notification/notification.module';
import { SecureDnaModule } from './securedna/securedna.module';
import { AclidModule } from './aclid/aclid.module';

@Module({
  imports: [
    HealthModule,
    getConfigModule(),
    // Async so graphqlOptions reads ConfigService (after .env is loaded); see
    // graphql-options.ts for why stack traces are set explicitly.
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      imports: [ConfigModule],
      useFactory: graphqlOptions,
      inject: [ConfigService]
    }),

    // Load the MongoDB connection based on the config service
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => ({
        uri: configService.get('database.uri')
      }),
      inject: [ConfigService]
    }),
    AuthModule,
    DampLabServicesModule,
    ParameterSetsModule,
    CatalogExportModule,
    WorkflowModule,
    CategoriesModule,
    BundlesModule,
    JobModule,
    SOWModule,
    SowPresetModule,

    // The Reset module drops the database. It used to be registered
    // unconditionally with the comment below as its only protection; nothing in
    // the tree grants it auth by default, so it is now opt-in per environment as
    // well as staff-guarded at the resolver. Nothing in this repo calls its
    // mutations — the seed scripts talk to Mongo directly.
    ...(process.env.ENABLE_RESET_MODULE === 'true' ? [ResetModule] : []),

    CommentModule,
    AnnouncementModule,
    TrainingModule,
    TemplateModule,
    BugReportModule,
    NotionBugsModule,
    CustomerManagementModule,
    CustomerProfileModule,
    ActivityModule,
    InvoiceModule,
    JobPaymentModule,
    InventoryModule,
    AgentModule,
    ProtocolsModule,
    BookingModule,
    UsageBillingModule,
    ApiKeyModule,
    StationModule,
    ProtocolMapModule,
    NotificationModule,
    SecureDnaModule,
    AclidModule
  ],
  controllers: [AppController],
  providers: [AppService]
})
export class AppModule {}

/**
 * Dynamically load the ConfigModule based on an environment variable.
 *
 * This allows:
 *   - Easy switching between multiple environment configs (dev, staging, prod).
 *   - Compatibility with containerized or cloud environments (like Docker or Kubernetes),
 *     where variables are injected at runtime. In these cases, runtime environment
 *     variables still take precedence over values in `.env`, ensuring no break in behavior.
 *
 * Examples:
 *   ENV_FILE=staging npm run start
 *   → Loads `.env.staging`
 *
 *   If no ENV_FILE is provided:
 *   → Loads `.env`
 */
function getConfigModule(): Promise<DynamicModule> {
  // Determine which .env file to load
  const envFile = process.env.ENV_FILE ? `.env.${process.env.ENV_FILE}` : '.env';

  console.info(`Loading config from: ${envFile}`);
  return ConfigModule.forRoot({
    envFilePath: envFile,
    load: [config],
    isGlobal: true
  });
}
