import {
  BadRequestException,
  Injectable,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';
import { z } from 'zod';

@Injectable()
export class ZodValidationPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    const type = metadata.metatype as { schema?: z.ZodType } | undefined;
    if (!type?.schema) return value;
    const result = type.schema.safeParse(value);
    if (!result.success)
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        errors: result.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: 'Invalid value',
        })),
      });
    return result.data;
  }
}
