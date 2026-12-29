import { Injectable } from '@nestjs/common';

/**
 * The files of the ingests that this process is storing. An ingest adds its key right before it
 * writes the file, not while it is still downloading, and takes it out when nothing of it can write
 * a row any more. So a file whose key is not in here has its row, or never gets one, whatever any
 * clock says. Only for this process: another one has a list of its own, and then the locks and the
 * ages of the file decide.
 */
@Injectable()
export class EmlFilesInUse {
  readonly keys = new Set<string>();
}
