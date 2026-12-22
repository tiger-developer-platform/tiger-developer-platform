import { IsBase64, IsBoolean, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, ValidateIf } from 'class-validator';
import type { NoteColor } from '@tiger-developer-platform/contracts';

export const NAME_MAX = 200;
export const TITLE_MAX = 500;
const TASK_MAX = 2000;
/** Of an image; base64 is a third longer. */
export const ASSET_BYTES_MAX = 15 * 1024 * 1024;
const ASSET_MAX = (ASSET_BYTES_MAX / 3) * 4;

export const NOTE_COLORS: NoteColor[] = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'gray'];
/** No SVG: it can carry scripts and links. */
export const ASSET_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'];

export class CreateNotebookDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name!: string;

  @IsIn(NOTE_COLORS)
  color!: NoteColor;
}

export class CreateSectionDto extends CreateNotebookDto {
  @IsUUID()
  notebookId!: string;
}

/** Changes to a notebook or section. */
export class UpdateGroupDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name?: string;

  @IsOptional()
  @IsIn(NOTE_COLORS)
  color?: NoteColor;
}

export class CreatePageDto {
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsUUID()
  sectionId!: string;

  @IsOptional()
  @IsUUID()
  parentId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(TITLE_MAX)
  title?: string;
}

export class SavePageDto {
  @IsOptional()
  @IsString()
  @MaxLength(TITLE_MAX)
  title?: string;

  @IsOptional()
  @IsBoolean()
  favorite?: boolean;

  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(1)
  revision?: number;
}

export class AddTaskDto {
  @IsString()
  @Matches(/\S/, { message: 'The task is empty.' })
  @MaxLength(TASK_MAX)
  text!: string;
}

/** The task as the task list gave it. */
export class CheckTaskDto {
  @IsInt()
  @Min(0)
  index!: number;

  @IsString()
  text!: string;

  @IsBoolean()
  checked!: boolean;
}

/** Where an item goes: before `beforeId`, or last when it is null. */
export class MoveNotebookDto {
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  beforeId!: string | null;
}

export class MoveSectionDto extends MoveNotebookDto {
  @IsUUID()
  notebookId!: string;
}

export class MovePageDto extends MoveNotebookDto {
  @IsUUID()
  sectionId!: string;

  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  parentId!: string | null;
}

export class CreateAssetDto {
  @IsIn(ASSET_TYPES)
  mime!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(ASSET_MAX, { message: 'The image is larger than 15 MB.' })
  @IsBase64()
  data!: string;
}
