import { InputType, Field, Float } from '@nestjs/graphql';
import JSON from 'graphql-type-json';
import { SOWStatus, SOWAdjustmentType, SOWAdjustmentCategory } from '../sow.model';

@InputType()
export class SOWTimelineInput {
  @Field({ description: 'Start date of the project' })
  startDate: Date;

  @Field({ description: 'End date of the project' })
  endDate: Date;

  @Field({ description: 'Duration of the project (e.g., "14 days", "5 weeks")' })
  duration: string;
}

@InputType()
export class SOWResourcesInput {
  @Field({ description: 'Project manager assigned to the project' })
  projectManager: string;

  @Field({ description: 'Keycloak sub of the project manager', nullable: true })
  projectManagerId?: string;

  @Field({ description: 'Project lead assigned to the project' })
  projectLead: string;

  @Field({ description: 'Keycloak sub of the project lead', nullable: true })
  projectLeadId?: string;
}

@InputType()
export class SOWPricingAdjustmentInput {
  @Field(() => SOWAdjustmentType, { description: 'Type of adjustment' })
  type: SOWAdjustmentType;

  @Field({ description: 'Description of the adjustment' })
  description: string;

  @Field(() => Float, { description: 'What this adjustment moves. Ignored when unitAmount is sent — the figure is derived there.' })
  amount: number;

  @Field(() => Float, { nullable: true, description: 'Amount for a single unit. When sent, the adjustment becomes unitAmount x multiplier.' })
  unitAmount?: number;

  @Field(() => Float, { nullable: true, description: 'How many units the unit amount is charged for. Omitted means 1.' })
  multiplier?: number;

  @Field(() => SOWAdjustmentCategory, { nullable: true, description: 'What the adjustment is charging for.' })
  category?: SOWAdjustmentCategory;

  @Field({ description: 'Reason for the adjustment', nullable: true })
  reason?: string;
}

@InputType()
/**
 * @deprecated Accepted and ignored. See `SOWDiscount` in sow.model.ts — the field
 * has never affected any total, and as of this release nothing persists a new
 * value. Kept for one release so existing callers do not start failing validation;
 * deleted with the field itself.
 */
export class SOWDiscountInput {
  @Field(() => Float, { description: 'Discount amount' })
  amount: number;

  @Field({ description: 'Reason for the discount' })
  reason: string;
}

@InputType()
export class SOWPricingInput {
  @Field(() => Float, { description: 'Base cost before adjustments', nullable: true })
  baseCost?: number;

  @Field(() => [SOWPricingAdjustmentInput], { description: 'List of pricing adjustments', defaultValue: [] })
  adjustments: SOWPricingAdjustmentInput[];

  @Field(() => Float, { description: 'Total cost after adjustments', nullable: true })
  totalCost?: number;

  @Field(() => SOWDiscountInput, { deprecationReason: 'Accepted and ignored; never applied to any total. Use adjustments with type DISCOUNT.', description: 'DEPRECATED — ignored.', nullable: true })
  discount?: SOWDiscountInput;
}

@InputType()
export class SOWServiceInput {
  @Field({ description: 'Service ID from DampLabService' })
  id: string;

  @Field({ description: 'Name of the service' })
  name: string;

  @Field({ description: 'Description of the service' })
  description: string;

  @Field(() => Float, {
    description:
      'Line total for the service — unit price times multiplier. Used only as a fallback when the service record carries no price of its own, and divided back down by the multiplier before it is used as one.',
    nullable: true
  })
  cost?: number;

  @Field(() => Float, { description: 'Price of a single run. Preferred over cost as the fallback, since it needs no dividing.', nullable: true })
  unitCost?: number;

  @Field(() => JSON, { description: 'Parameter values for pricing', nullable: true })
  formData?: any;

  @Field({ description: 'Category of the service' })
  category: string;

  /** Set by the server in collectSowServiceInputs; never accepted from the wire. */
  nodeId?: string;
}

@InputType()
export class CreateSOWInput {
  @Field({ description: 'ID of the job this SOW is for' })
  jobId: string;

  @Field({
    description: 'Ignored — SOW number is always assigned by the server on create.',
    nullable: true,
    deprecationReason: 'SOW numbers are server-generated; do not send this field.'
  })
  sowNumber?: string;

  @Field({ description: 'Date the SOW was created', nullable: true })
  date?: Date;

  @Field({
    description: 'Technician-entered title for the SOW document (e.g. "Agreement to Perform Research Services")',
    nullable: true
  })
  sowTitle?: string;

  @Field({ description: 'Name of the client' })
  clientName: string;

  @Field({ description: 'Email address of the client' })
  clientEmail: string;

  @Field({ description: 'Institution of the client' })
  clientInstitution: string;

  @Field({ description: 'Address of the client', nullable: true })
  clientAddress?: string;

  @Field(() => [String], { description: 'Array of scope of work bullet points' })
  scopeOfWork: string[];

  @Field(() => [String], { description: 'Array of deliverable descriptions' })
  deliverables: string[];

  @Field(() => [SOWServiceInput], { description: 'Services included in the SOW' })
  services: SOWServiceInput[];

  @Field(() => SOWTimelineInput, { description: 'Timeline information' })
  timeline: SOWTimelineInput;

  @Field(() => SOWResourcesInput, { description: 'Resource allocation' })
  resources: SOWResourcesInput;

  @Field(() => SOWPricingInput, { description: 'Pricing information' })
  pricing: SOWPricingInput;

  @Field({ description: 'Legacy free-text terms. The live document text lives on the SOW version; new SOWs need not send this.', nullable: true })
  terms?: string;

  @Field({ description: 'Additional information', nullable: true })
  additionalInformation?: string;

  @Field({ description: 'User who created the SOW (technician username/email)' })
  createdBy: string;

  @Field(() => SOWStatus, { description: 'Status of the SOW', defaultValue: SOWStatus.DRAFT, nullable: true })
  status?: SOWStatus;
}
