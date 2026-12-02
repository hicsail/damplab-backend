import { Test } from '@nestjs/testing';
import { GraphQLSchemaBuilderModule, GraphQLSchemaFactory } from '@nestjs/graphql';
import { GraphQLInputObjectType } from 'graphql';
import { SOWResolver } from '../sow.resolver';

/**
 * GraphQL coerces an omitted field to its defaultValue before any service code runs, so a
 * default of [] on a list the save treats as "omitted keeps the stored one" silently clears it.
 */
describe('SowInputsInput list defaults', () => {
  let fields: Record<string, { defaultValue?: unknown }>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [GraphQLSchemaBuilderModule] }).compile();
    const schema = await moduleRef.get(GraphQLSchemaFactory).create([SOWResolver]);
    fields = (schema.getType('SowInputsInput') as GraphQLInputObjectType).getFields();
  });

  it.each(['adjustments', 'lineOverrides'])('gives %s no default, so an omitted list stays omitted (F3)', (name) => {
    expect(fields[name]).toBeDefined();
    expect(fields[name].defaultValue).toBeUndefined();
  });

  it('still defaults the document lists that a save always resends', () => {
    expect(fields.scopeOfWork.defaultValue).toEqual([]);
  });
});
