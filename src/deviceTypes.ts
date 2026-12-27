export type PurifierStatus = {
  om: string | number;
  pwr: string | number;
  cl: boolean | number;
  mode: string;
  rh: number;
  rhset: number;
  func: string;
  wl: number;
  iaql: number;
  pm25: number;
  modelid: string;
  version: string;
  swversion: string;
  serial: string;
  serialNumber: string;
  hwversion: string;
  flttotal0: number;
  flttotal1: number;
  flttotal2: number;
  wicktotal: number;
  steps: number;
};

export type Status = Partial<PurifierStatus> & Partial<Record<'fltsts0' | 'fltsts1' | 'fltsts2' | 'wicksts', number>>;
