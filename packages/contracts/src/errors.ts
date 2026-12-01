/**
 * The error envelope shape — one definition for api (which answers with it)
 * and core (which parses it).
 */

export interface ErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    details?: any;
  };
}
