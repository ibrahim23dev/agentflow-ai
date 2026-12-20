import { SetMetadata } from '@nestjs/common';
export const IS_PUBLIC = Symbol('public_endpoint');
export const Public = () => SetMetadata(IS_PUBLIC, true);
