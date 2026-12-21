import { IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';

const NAME_MAX = 200;

export class SaveLoadPlanDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name!: string;

  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  scenarioId!: string | null;

  @IsObject()
  config!: Record<string, unknown>;
}

export class StartLoadRunDto {
  @IsUUID()
  planId!: string;

  @IsObject()
  config!: Record<string, unknown>;

  @IsString()
  @MaxLength(NAME_MAX)
  scenarioName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(NAME_MAX)
  environmentName!: string | null;

  /** Checked by the engine's reader (readLoadBundle). */
  @IsObject()
  bundle!: Record<string, unknown>;
}
