import { Float, Resolver, ResolveField, Parent } from '@nestjs/graphql';
import { SOWService as SOWServiceLine, SowLineOverride } from './sow.model';
import { SowVersionService as SowVersionServiceLine, SowVersionInputs } from './sow-version.model';
import { canSeeAllPricingTiers } from '../pricing/pricing-visibility';
import { CurrentUser } from '../auth/user.decorator';
import { User } from '../auth/user.interface';

type CatalogLine = { catalogUnitCost?: number; catalogCost?: number };

const catalogUnitCost = (line: CatalogLine, user: User): number | null => (canSeeAllPricingTiers(user) ? line.catalogUnitCost ?? null : null);
const catalogCost = (line: CatalogLine, user: User): number | null => (canSeeAllPricingTiers(user) ? line.catalogCost ?? null : null);

/**
 * Gates the catalog figures of a SOW service line behind `internal-fields:read`.
 * The type appears in `SOW.services`, `liveServices`, `billableServices` and version
 * `inputs.services`; this resolver covers `SOW.services`. `liveServices`, `billableServices`
 * and version `inputs.services` resolve as `SowVersionService`, so
 * `SowVersionServiceLineFieldsResolver` covers them.
 * Aliased imports: `SOWService` and `SowVersionService` are also Nest service names.
 */
@Resolver(() => SOWServiceLine)
export class SowServiceLineFieldsResolver {
  @ResolveField(() => Float, { nullable: true })
  catalogUnitCost(@Parent() line: SOWServiceLine, @CurrentUser() user: User): number | null {
    return catalogUnitCost(line, user);
  }

  @ResolveField(() => Float, { nullable: true })
  catalogCost(@Parent() line: SOWServiceLine, @CurrentUser() user: User): number | null {
    return catalogCost(line, user);
  }
}

/** The same gate for `SowVersionService`: `liveServices`, `billableServices` and version `inputs.services`. */
@Resolver(() => SowVersionServiceLine)
export class SowVersionServiceLineFieldsResolver {
  @ResolveField(() => Float, { nullable: true })
  catalogUnitCost(@Parent() line: SowVersionServiceLine, @CurrentUser() user: User): number | null {
    return catalogUnitCost(line, user);
  }

  @ResolveField(() => Float, { nullable: true })
  catalogCost(@Parent() line: SowVersionServiceLine, @CurrentUser() user: User): number | null {
    return catalogCost(line, user);
  }
}

/** `lineOverrides` is non-null on GraphQL; a version frozen before overrides existed reads as []. */
@Resolver(() => SowVersionInputs)
export class SowVersionInputsFieldsResolver {
  @ResolveField(() => [SowLineOverride])
  lineOverrides(@Parent() inputs: SowVersionInputs): SowLineOverride[] {
    return inputs.lineOverrides ?? [];
  }
}
