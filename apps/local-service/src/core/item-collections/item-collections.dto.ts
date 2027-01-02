import type { CreateCollectionPayload, MoveToCollectionPayload, UpdateCollectionPayload } from '@tiger-developer-platform/contracts';
import { IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, ValidateIf } from 'class-validator';

const COLOR = /^#[0-9a-fA-F]{6}$/;

export class CreateItemCollectionDto implements CreateCollectionPayload {
  @IsString()
  @Matches(/\S/, { message: 'Enter a name.' })
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @Matches(COLOR, { message: 'The color must be a #rrggbb value.' })
  color?: string | null;
}

export class UpdateItemCollectionDto implements UpdateCollectionPayload {
  @IsOptional()
  @IsString()
  @Matches(/\S/, { message: 'Enter a name.' })
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @Matches(COLOR, { message: 'The color must be a #rrggbb value.' })
  color?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class MoveToCollectionDto implements MoveToCollectionPayload {
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  collectionId!: string | null;
}
