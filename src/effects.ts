import type { Tuple } from '@tunako/nest';
import type { Access } from './access';

/** The OpenFGA writes a transaction wants, applied once it has committed. */
export class Effects {
  readonly write: Tuple[] = [];
  readonly remove: Tuple[] = [];

  async apply(access: Access): Promise<void> {
    await access.remove(this.remove);
    await access.write(this.write);
  }
}
