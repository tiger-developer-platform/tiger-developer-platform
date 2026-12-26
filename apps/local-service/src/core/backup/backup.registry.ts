import { Injectable } from '@nestjs/common';

/** What a module keeps outside the database. */
export interface BackupContribution {
  /** Entries of the OS credential store. */
  accounts?: () => string[];
  /** Folders in the data folder. */
  directories?: string[];
}

/** Modules tell here what a backup has to take besides the database. */
@Injectable()
export class BackupRegistry {
  private readonly contributions: BackupContribution[] = [];

  register(contribution: BackupContribution): void {
    this.contributions.push(contribution);
  }

  accounts(): string[] {
    return [...new Set(this.contributions.flatMap((item) => item.accounts?.() ?? []))];
  }

  directories(): string[] {
    return [...new Set(this.contributions.flatMap((item) => item.directories ?? []))];
  }
}
