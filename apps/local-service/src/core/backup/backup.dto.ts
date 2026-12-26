import { IsBoolean, IsObject, IsString, Matches, MaxLength } from 'class-validator';

export class CreateBackupDto {
  @IsString()
  @MaxLength(1000)
  password!: string;

  @IsBoolean()
  includeHistory!: boolean;

  @IsObject()
  settings!: Record<string, unknown>;

  @IsString()
  @MaxLength(50)
  appVersion!: string;
}

export class UnlockBackupDto {
  @IsString()
  @MaxLength(1000)
  password!: string;
}

export class RestoreBackupDto {
  /** Settings of the UI now, kept with the data that is replaced. */
  @IsObject()
  settings!: Record<string, unknown>;
}

export class RestorePreviousDto extends RestoreBackupDto {
  @Matches(/^\d{8}-\d{6}$/)
  stamp!: string;
}
