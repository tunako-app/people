import { Inject, Injectable } from '@nestjs/common';
import { formatUrn } from '@tunako/contracts';
import { TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';

/** `urn:tunako:<org>:people:<type>:<id>` for the objects of this app. */
@Injectable()
export class Urns {
  constructor(@Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig) {}

  employee = (id: string) => formatUrn({ org: this.cfg.org, app: 'people', type: 'employee', id });
  team = (id: string) => formatUrn({ org: this.cfg.org, app: 'people', type: 'team', id });
  leave = (id: string) => formatUrn({ org: this.cfg.org, app: 'people', type: 'leave', id });
}

/** The id at the end of a URN, whatever its type. */
export const idOfUrn = (urn: string): string => urn.split(':').slice(-1)[0];
