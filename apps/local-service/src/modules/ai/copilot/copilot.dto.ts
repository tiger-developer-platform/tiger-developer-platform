import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CopilotDownloadDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  registry?: string;
}

export class CopilotSignInDto {
  @IsOptional()
  @Matches(/^([a-z0-9-]+\.ghe\.com)?$/i, { message: 'Enter the address of your company on GitHub, such as company.ghe.com.' })
  host?: string;
}
