import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import type { ParseProgramResponse, ProgramCallResponse } from '@tiger-developer-platform/contracts';

import { ConnectionsService, parseOptions, type ConnectionProfile } from '../connections/connections.service';
import { ConnectionContextService } from './connection-context.service';
import { Db2iDriver } from './db2i.driver';
import { DriverFactory } from './driver.factory';
import type { ProgramCallDto } from './dto/program-call.dto';
import { isReadOnlyConnection } from './read-only';
import { errorText } from './transaction-sessions.service';

/** Calls IBM i programs described by PCML. */
@Injectable()
export class ProgramCallService {
  private readonly logger = new Logger(ProgramCallService.name);

  constructor(
    private readonly connections: ConnectionsService,
    private readonly driverFactory: DriverFactory,
    private readonly contextService: ConnectionContextService,
  ) {}

  /** The programs of a PCML document with their parameters. Nothing is sent to the system. */
  async parse(connectionId: string, pcml: string): Promise<ParseProgramResponse> {
    const { driver } = this.target(connectionId);
    try {
      return await driver.parseProgram(pcml);
    } catch (error) {
      throw new BadRequestException(errorText(error));
    }
  }

  async call(connectionId: string, dto: ProgramCallDto): Promise<ProgramCallResponse> {
    const { profile, driver } = this.target(connectionId);
    // What a program does is not known, so it may write.
    if (isReadOnlyConnection(profile)) {
      throw new ForbiddenException(
        'This connection is read-only: a program may change data, so it cannot be called. ' +
          'Turn off "Read-only connection" in the connection settings to call programs.',
      );
    }
    // The tunnel leads to the database port only.
    if (parseOptions(profile.options_json).ssh?.enabled) {
      throw new BadRequestException('Programs cannot be called over an SSH tunnel: they use other ports than the database.');
    }

    const { connection, password } = await this.contextService.resolve(connectionId);
    const where = `${dto.library}/${dto.program}. Connection: ${connection.name}`;
    try {
      const result = await driver.callProgram(connection, password, dto);
      this.logger.log(`Program call ${result.stage} in ${result.durationMs} ms: ${where}`);
      return result;
    } catch (error) {
      this.logger.warn(`Program call failed: ${where}: ${errorText(error)}`);
      throw new BadRequestException(errorText(error));
    }
  }

  /** Stops waiting for a call; the program itself may go on. */
  cancel(connectionId: string, callId: string): Promise<{ cancelled: boolean }> {
    return this.target(connectionId).driver.cancelProgram(callId);
  }

  private target(connectionId: string): { profile: ConnectionProfile; driver: Db2iDriver } {
    const profile = this.connections.findOne(connectionId);
    const driver = this.driverFactory.getDriver(profile);
    if (!(driver instanceof Db2iDriver)) throw new BadRequestException('Programs can only be called on IBM i connections.');
    return { profile, driver };
  }
}
