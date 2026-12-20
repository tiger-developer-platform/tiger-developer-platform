import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator';

export class SaveHttpClientCertificateDto {
  @IsString()
  @MaxLength(255)
  host!: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number | null;

  @IsIn(['pem', 'pfx'])
  kind!: 'pem' | 'pfx';

  @IsOptional()
  @IsString()
  @MaxLength(1_000_000)
  cert?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  certFileName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1_000_000)
  key?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  keyFileName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2_000_000)
  pfxBase64?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  pfxFileName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  passphrase?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class CertificateMatchDto {
  @IsString()
  @MaxLength(8192)
  url!: string;
}

export class SaveHttpCaCertificateDto {
  @IsString()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5_000_000)
  pem?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1_000_000)
  derBase64?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  fileName?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
